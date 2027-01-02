import { existsSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, join, relative } from "node:path";
import ts from "typescript";
import { canonicalPath, records, type Repository } from "./git.ts";

interface Project extends ts.ParsedCommandLine {
    roots: ReadonlySet<string>;
    program: () => ts.Program;
}

type Inputs = ReturnType<typeof compilerInputs>;

function load(file: string, cache: Map<string, Project>, inputs: Inputs) {
    const saved = cache.get(file);
    if (saved) return saved;
    const project = ts.getParsedCommandLineOfConfigFile(file, {}, {
        ...ts.sys,
        ...inputs,
        onUnRecoverableConfigFileDiagnostic(issue) {
            throw new Error(ts.flattenDiagnosticMessageText(issue.messageText, "\n"));
        },
    });
    if (!project) throw new Error("Cannot read " + file);
    // An empty include list is legitimate when linting files outside the build.
    const noInputs = 18003;
    const errors = project.errors.filter((error) => error.code !== noInputs);
    if (errors.length) {
        throw new Error(file + ": " + ts.formatDiagnostics(errors, ts.createCompilerHost(project.options)));
    }
    let program: ts.Program | undefined;
    const parsed = {
        ...project,
        roots: new Set(project.fileNames),
        program: () => program ??= makeProgram(project, [], inputs),
    };
    cache.set(file, parsed);
    return parsed;
}

function projectsFor(config: string, cache: Map<string, Project>, inputs: Inputs) {
    const projects: Project[] = [];
    const queue = new Set([config]);
    for (const file of queue) {
        const project = load(file, cache, inputs);
        projects.push(project);
        for (const reference of project.projectReferences ?? []) queue.add(ts.resolveProjectReferencePath(reference));
    }
    return projects;
}

function outsideBuild(file: string, candidates: Project[], inputs: Inputs) {
    const [nearest] = candidates;
    if (!nearest.projectReferences?.length || nearest.fileNames.length) return nearest;
    // A solution file can contain only references. Use a child only when resolution identifies it uniquely.
    const imports = ts.preProcessFile(readFileSync(file, "utf8"), true, true).importedFiles
        .filter((entry) => !isBuiltin(entry.fileName));
    const matches = candidates.slice(1).filter((project) =>
        project.fileNames.length &&
        imports.every((entry) => ts.resolveModuleName(entry.fileName, file, project.options, inputs).resolvedModule)
    );
    if (matches.length === 1) return matches[0];
    if (Object.keys(nearest.options).some((key) => key !== "configFilePath")) return nearest;
    const path = relative(inputs.getCurrentDirectory(), file);
    console.warn("No single referenced project owns " + path + ". Using standalone strict analysis.");
    return null;
}

function owner(dir: string, path: string, cache: Map<string, Project>, inputs: Inputs) {
    const file = join(dir, path);
    let current = dirname(path);
    let nearest: Project[] | undefined;
    for (;;) {
        for (const name of ["tsconfig.eslint.json", "tsconfig.json"]) {
            const config = join(dir, current, name);
            if (!existsSync(config)) continue;
            const projects = projectsFor(config, cache, inputs);
            // A parent can see redirected sources that belong to a referenced project's roots.
            const member = projects.find((project) => project.roots.has(file)) ??
                projects.find((project) => project.program().getSourceFile(file));
            if (member) return member;
            nearest ??= projects;
        }
        if (current === ".") return nearest ? outsideBuild(file, nearest, inputs) : null;
        current = dirname(current);
    }
}

// Resolve workspace links at the package root, before checking if the requested file exists.
function workspacePaths(root: string, dir: string) {
    const packages = new Map<string, string>();
    return (file: string) => {
        const name = /^.*\/node_modules\/(?:@[^/]+\/)?[^/]+/.exec(file)?.[0];
        if (!name) return file;
        let target = packages.get(name);
        if (!target) {
            const path = relative(root, canonicalPath(name));
            const workspace = path !== ".." && !path.startsWith("../") && !path.split("/").includes("node_modules");
            target = workspace ? join(dir, path) : name;
            packages.set(name, target);
        }
        return target + file.slice(name.length);
    };
}

function compilerInputs(repo: Repository, dir: string) {
    const getCurrentDirectory = () => dir;
    if (dir === repo.root) return { ...ts.sys, getCurrentDirectory };
    const snapshotPath = workspacePaths(repo.root, dir);
    const ignored = new Set(
        records(repo.git(["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"]))
            .map((path) => path.replace(/\/$/, "")),
    );
    function generated(path: string) {
        for (let parent = path; parent !== "."; parent = dirname(parent)) {
            if (ignored.has(parent)) return true;
        }
        return false;
    }
    function local(name: string) {
        const file = snapshotPath(name);
        if (!file.startsWith(dir + "/") || existsSync(file)) return file;
        const path = relative(dir, file);
        return generated(path) ? join(repo.root, path) : file;
    }
    const readDirectory: ts.System["readDirectory"] = (name, ...patterns) => {
        const root = snapshotPath(name);
        const files = ts.sys.readDirectory(root, ...patterns);
        if (root !== dir && !root.startsWith(dir + "/")) return files;
        const working = join(repo.root, relative(dir, root));
        for (const file of ts.sys.readDirectory(working, ...patterns)) {
            const path = relative(repo.root, file);
            if (generated(path)) files.push(join(dir, path));
        }
        return [...new Set(files)];
    };
    return {
        getCurrentDirectory,
        readDirectory,
        realpath: (name: string) => canonicalPath(snapshotPath(name)),
        getDirectories: (name: string) => ts.sys.getDirectories(local(name)),
        fileExists: (name: string) => ts.sys.fileExists(local(name)),
        readFile: (name: string) => ts.sys.readFile(local(name)),
        directoryExists: (name: string) => ts.sys.directoryExists(local(name)),
    };
}

const standalone: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    strict: true,
    skipLibCheck: true,
    types: ["node"],
};

function makeProgram(project: ts.ParsedCommandLine | null, files: string[], inputs: Inputs) {
    const options = { ...(project?.options ?? standalone), noEmit: true };
    const host = Object.assign(ts.createCompilerHost(options, true), {
        fileExists: inputs.fileExists,
        readFile: inputs.readFile,
        directoryExists: inputs.directoryExists,
        readDirectory: inputs.readDirectory,
        getDirectories: inputs.getDirectories,
        realpath: inputs.realpath,
        getCurrentDirectory: inputs.getCurrentDirectory,
        useSourceOfProjectReferenceRedirect: () => true,
    });
    const names = new Set(project?.fileNames);
    for (const file of files) names.add(join(inputs.getCurrentDirectory(), file));
    // Setting typeRoots disables TypeScript's package lookup for entries such as "vitest/globals".
    const wantsNode = options.types ? options.types.includes("node") : !options.typeRoots;
    if (wantsNode && !ts.resolveTypeReferenceDirective("node", undefined, options, host).resolvedTypeReferenceDirective) {
        names.add(join(import.meta.dirname, "node_modules/@types/node/index.d.ts"));
        options.types = options.types?.filter((name) => name !== "node");
    }
    return ts.createProgram({
        rootNames: [...names],
        options,
        host,
        projectReferences: project?.projectReferences,
    });
}

export interface LintProject {
    files: string[];
    program: ts.Program;
    configured: ts.Program;
    sourceProgram: (file: string) => ts.Program;
}

export function* lintProjects(repo: Repository, dir: string, paths: string[]): Generator<LintProject> {
    const inputs = compilerInputs(repo, dir);
    const cache = new Map<string, Project>();
    const groups = new Map<Project | null, string[]>();
    for (const path of paths) {
        const project = owner(dir, path, cache, inputs);
        const files = groups.get(project) ?? [];
        files.push(path);
        groups.set(project, files);
    }
    for (const [project, files] of groups) {
        const configured = project?.program();
        const program = configured && files.every((file) => configured.getSourceFile(join(dir, file)))
            ? configured
            : makeProgram(project, files, inputs);
        // TypeScript skips semantic diagnostics for sources redirected from a referenced project.
        const redirects = new Map<string, Project>();
        for (const ref of project?.projectReferences ?? []) {
            for (const child of projectsFor(ts.resolveProjectReferencePath(ref), cache, inputs)) {
                for (const root of child.roots) redirects.set(root, child);
            }
        }
        const sourceProgram = (file: string) => redirects.get(file)?.program() ?? program;
        yield { files, program, configured: configured ?? program, sourceProgram };
    }
}

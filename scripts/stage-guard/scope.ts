import { existsSync, lstatSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { records, type Repository } from "./git.ts";

export const javascript = new Set([".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx"]);
export const typescript = new Set([".ts", ".tsx"]);
export const shell = new Set([".sh", ".bash", ".ksh"]);
export const measured = new Set([".py", ".swift", ".go", ".rs"]);
const supported = new Set([...javascript, ...shell, ...measured]);

export type Source = { kind: "working" } | { kind: "staged" } | { kind: "revision"; ref: string };
export interface Selection {
    source: Source;
    diff: string[];
    paths: string[];
    whole: boolean;
    include: "diff" | "files" | "changes";
}
export interface Hunk {
    oldStart: number;
    oldCount: number;
    newStart: number;
    newCount: number;
}
export interface FileChange {
    from: string;
    added: Set<number>;
    removedBefore: Map<number, string>;
    hunks: Hunk[];
    newlyAdded: boolean;
}
export type Lines = Map<string, FileChange | "whole">;

function diffHunks(repo: Repository, diff: string[], paths: string[]) {
    const patch = repo.git([
        "--literal-pathspecs",
        "diff",
        "--no-color",
        "--no-relative",
        "--no-ext-diff",
        "--no-textconv",
        "--find-renames",
        "--text",
        "--unified=0",
        "--inter-hunk-context=0",
        ...diff,
        "--",
        ...paths,
    ]);
    const added = new Set<number>();
    const removedBefore = new Map<number, string>();
    const hunks: Hunk[] = [];
    // The repeated capture keeps the last removed line next to the first unchanged line after the hunk.
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@[^\n]*\n(?:-([^\n]*)\n)*/gm;
    for (const match of patch.toString().matchAll(header)) {
        const oldStart = Number(match[1]);
        const oldCount = Number(match.at(2) ?? "1");
        const newStart = Number(match[3]);
        const newCount = Number(match.at(4) ?? "1");
        const removed = match.at(5);
        if (removed !== undefined) removedBefore.set(newStart + Math.max(1, newCount), removed.trim());
        hunks.push({ oldStart, oldCount, newStart, newCount });
        for (let i = newStart; i < newStart + newCount; i++) added.add(i);
    }
    return { added, hunks, removedBefore };
}

function changes(repo: Repository, { diff, paths }: Selection) {
    const recordsByPath = records(
        repo.git([
            "diff",
            "--name-status",
            "-z",
            "--no-relative",
            "--find-renames",
            "--diff-filter=ACMRT",
            ...diff,
            "--",
            ...paths,
        ]),
    );
    const changed = new Map<string, { pair: string[]; newlyAdded: boolean }>();
    for (let i = 0; i < recordsByPath.length;) {
        const status = recordsByPath[i++];
        const from = recordsByPath[i++];
        if (status.startsWith("R") || status.startsWith("C")) {
            const to = recordsByPath[i++];
            changed.set(to, { pair: [from, to], newlyAdded: false });
        } else {
            changed.set(from, { pair: [from], newlyAdded: status === "A" });
        }
    }
    return changed;
}

function selectedFiles(repo: Repository, selection: Selection) {
    const { paths, source, include } = selection;
    const list = (...args: string[]) => records(repo.git([...args, "-z", "--", ...paths]));
    const untracked = new Set(
        source.kind === "working" && include !== "diff" ? list("ls-files", "--others", "--exclude-standard") : [],
    );
    const changed = changes(repo, selection);
    const files = include !== "files"
        ? [...changed.keys()]
        : source.kind === "revision"
        ? list("ls-tree", "-r", "--name-only", source.ref)
        : list("ls-files", "--cached");
    if (include === "changes" && source.kind === "working") {
        files.push(...list("diff", "--cached", "--name-only"));
    }
    return { names: new Set([...files, ...untracked]), untracked, changed };
}

export function select(repo: Repository, selection: Selection): Lines {
    const { names, untracked, changed } = selectedFiles(repo, selection);
    const { source, whole, diff } = selection;
    const result: Lines = new Map();
    for (const path of [...names].sort()) {
        if (!supported.has(extname(path))) continue;
        if (source.kind === "working" && !lstatSync(join(repo.root, path), { throwIfNoEntry: false })?.isFile()) continue;
        const entry = changed.get(path) ?? { pair: [path], newlyAdded: false };
        result.set(path, whole || untracked.has(path) ? "whole" : {
            from: entry.pair[0],
            newlyAdded: entry.newlyAdded,
            ...diffHunks(repo, diff, entry.pair),
        });
    }
    return result;
}

function readEntries(repo: Repository, source: Exclude<Source, { kind: "working" }>) {
    const index = source.kind === "staged";
    const listing = index ? ["ls-files", "--stage", "-z"] : ["ls-tree", "-rz", source.ref];
    return records(repo.git(listing)).flatMap((record) => {
        const separator = record.indexOf("\t");
        const [mode, second, third] = record.slice(0, separator).split(" ");
        // Conflict stages have no single source blob until Git records a resolution.
        if (index && third !== "0") return [];
        return [{ mode, oid: index ? second : third, path: record.slice(separator + 1) }];
    });
}

const contextSuffixes = new Set([...javascript, ".mts", ".cts", ".json", ".jsonc"]);
const configNames = new Set([".gitignore", ".swiftlint.yml", ".swiftlint.yaml", ".shellcheckrc", "shellcheckrc"]);

function linkDependencies(root: string, dir: string, directories: Set<string>) {
    for (const subdir of directories) {
        const modules = join(subdir, "node_modules");
        if (existsSync(join(root, modules))) symlinkSync(join(root, modules), join(dir, modules), "dir");
    }
}

// Read raw blobs, not checkout-filtered content or a second copy of the live files.
export function snapshot(repo: Repository, source: Source, targets: Lines, dir: string) {
    if (source.kind === "working") return repo.root;
    const needsProject = [...targets.keys()].some((path) => javascript.has(extname(path)));
    const needsAllTracked = [...targets.keys()].some((path) => shell.has(extname(path)) || extname(path) === ".go");
    const entries = readEntries(repo, source).filter(({ path, mode }) => {
        if (!mode.startsWith("100")) {
            targets.delete(path);
            return false;
        }
        // ShellCheck can source any tracked file, and Go builds need go.mod, vendor/, and //go:embed assets.
        return needsAllTracked || targets.has(path) || configNames.has(basename(path)) ||
            (needsProject && contextSuffixes.has(extname(path)));
    });
    mkdirSync(dir);
    const objects = repo.git(["cat-file", "--batch"], entries.map((entry) => entry.oid + "\n").join(""));
    const directories = new Set<string>();
    let offset = 0;
    for (const { path, oid } of entries) {
        const end = objects.indexOf(10, offset);
        const [id, kind, size] = objects.toString("ascii", offset, end).split(" ");
        if (id !== oid || kind !== "blob") throw new Error("Missing Git blob for " + path);
        const file = join(dir, path);
        mkdirSync(dirname(file), { recursive: true });
        offset = end + 1;
        writeFileSync(file, objects.subarray(offset, offset + Number(size)), { flag: "wx" });
        offset += Number(size) + 1;
        let parent = dirname(path);
        while (!directories.has(parent)) {
            directories.add(parent);
            parent = dirname(parent);
        }
    }
    if (needsProject) linkDependencies(repo.root, dir, directories);
    return dir;
}

export function diffBase(repo: Repository, diff: string[]): Source {
    if (!diff.length) return { kind: "staged" };
    if (diff[0] === "--cached") return { kind: "revision", ref: diff[1] ?? "HEAD" };
    // Git expands ranges to excluded commits, including the merge base of A...B.
    const revisions = repo.git(["rev-parse", "--revs-only", ...diff]).toString().trim().split("\n");
    const base = revisions.find((rev) => rev.startsWith("^"));
    return { kind: "revision", ref: base ? base.slice(1) : revisions[0] };
}

export function scanIgnores(repo: Repository, source: Source) {
    const paths = source.kind === "revision"
        ? repo.git(["ls-tree", "-rz", "--name-only", source.ref])
        : repo.git(["ls-files", "-z"]);
    const version = source.kind === "revision" ? ["--source=" + source.ref] : ["--cached"];
    const attributes = records(
        repo.git(["check-attr", ...version, "--stdin", "-z", "linguist-generated"], paths.toString()),
    );
    const ignores: string[] = [];
    for (let i = 0; i < attributes.length; i += 3) {
        if (["set", "true"].includes(attributes[i + 2])) ignores.push(attributes[i]);
    }
    if (source.kind === "working") {
        for (const options of [[], ["--ignored"]]) {
            const files = repo.git(["ls-files", "--others", "--exclude-standard", "--directory", "-z", ...options]);
            for (const path of records(files)) {
                const item = path.replace(/\/$/, "");
                ignores.push(item, item + "/**");
            }
        }
    }
    return ignores;
}

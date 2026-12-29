import { existsSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { z } from "zod";
import { analyzeRaw, type Diagnostic, type Input } from "./analyzer.ts";

const goListPackage = z.object({
    Dir: z.string(),
    GoFiles: z.array(z.string()).optional(),
    TestGoFiles: z.array(z.string()).optional(),
    XTestGoFiles: z.array(z.string()).optional(),
    CgoFiles: z.array(z.string()).optional(),
    IgnoredGoFiles: z.array(z.string()).optional(),
    Error: z.object({ Err: z.string() }).optional(),
});

const golangciReport = z.object({
    Issues: z.array(z.object({
        FromLinter: z.string(),
        Text: z.string(),
        Pos: z.object({
            Filename: z.string(),
            Line: z.int().nonnegative(),
            Column: z.int().nonnegative().optional(),
        }),
    })).nullable(),
});

function findWorkspaceFile(root: string, modRel: string): string | null {
    let current = modRel;
    for (;;) {
        const candidate = join(root, current, "go.work");
        if (existsSync(candidate)) return candidate;
        if (current === ".") return null;
        current = dirname(current);
    }
}

function offlineEnv(modDir: string, workFile: string | null): NodeJS.ProcessEnv {
    return {
        ...process.env,
        // Go uses PWD for source paths even when cwd resolves to the same directory through a symlink.
        PWD: modDir,
        GOPROXY: "off",
        GOSUMDB: "off",
        GONOPROXY: "none",
        GONOSUMDB: "none",
        GOVCS: "*:off",
        GOTOOLCHAIN: "local",
        GOWORK: workFile ?? "off",
    };
}

function findModuleRoot(root: string, path: string): string | null {
    let current = dirname(path);
    for (;;) {
        if (existsSync(join(root, current, "go.mod"))) return current;
        if (current === ".") return null;
        current = dirname(current);
    }
}

function parseJsonStream<T>(raw: string, schema: z.ZodType<T>): T[] {
    const trimmed = raw.trim();
    if (!trimmed) throw new Error("Empty JSON output from go list.");
    const chunks = trimmed.split(/^(?=\{)/mu).filter((chunk) => chunk.trim().length > 0);
    if (!chunks.length) throw new Error("Unexpected non-JSON output from go list.");
    return chunks.map((chunk) => schema.parse(JSON.parse(chunk)));
}

function formatGoError(raw: string): string {
    if (/export data version \d+ is greater than maximum supported version \d+/i.test(raw)) {
        return raw + " Rebuild or upgrade golangci-lint so it matches the installed Go version.";
    }
    if (/GOPROXY=off|module lookup disabled|missing go\.sum/i.test(raw)) {
        return raw + " Populate the local Go module cache (for example, go mod download) before staging.";
    }
    return raw;
}

function packageArg(modDir: string, pkgDir: string): string {
    const rel = relative(modDir, pkgDir);
    return rel ? "./" + rel : ".";
}

function packageActiveFiles(root: string, pkgDir: string, pkg: z.infer<typeof goListPackage>) {
    return [
        ...(pkg.GoFiles ?? []),
        ...(pkg.TestGoFiles ?? []),
        ...(pkg.XTestGoFiles ?? []),
        ...(pkg.CgoFiles ?? []),
    ].map((file) => relative(root, join(pkgDir, file)));
}

function ignoredNotices(ignored: string[], targetSet: Set<string>, accounted: Set<string>): Diagnostic[] {
    const notices: Diagnostic[] = [];
    for (const file of ignored) {
        accounted.add(file);
        if (!targetSet.has(file)) continue;
        notices.push({
            path: file,
            line: 0,
            rule: "golangci-lint(build-tags)",
            severity: "notice",
            message: file +
                " is excluded by Go build constraints for the current platform; skipped golangci-lint (complexity checks still apply).",
        });
    }
    return notices;
}

function classifyPackages(
    root: string,
    modDir: string,
    targetSet: Set<string>,
    packages: z.infer<typeof goListPackage>[],
) {
    const diagnostics: Diagnostic[] = [];
    const activeDirs = new Set<string>();
    const accounted = new Set<string>();
    for (const pkg of packages) {
        const pkgDir = realpathSync(pkg.Dir);
        const ignored = (pkg.IgnoredGoFiles ?? []).map((file) => relative(root, join(pkgDir, file)));
        const active = packageActiveFiles(root, pkgDir, pkg);
        for (const file of active) accounted.add(file);
        diagnostics.push(...ignoredNotices(ignored, targetSet, accounted));
        if (pkg.Error) {
            if (!/build constraints exclude all Go files/i.test(pkg.Error.Err)) {
                throw new Error(formatGoError(pkg.Error.Err));
            }
            continue;
        }
        if (active.some((file) => targetSet.has(file))) activeDirs.add(packageArg(modDir, pkgDir));
    }
    const missing = [...targetSet].filter((file) => !accounted.has(file));
    if (missing.length) {
        throw new Error("go list did not account for requested Go file(s): " + missing.join(", "));
    }
    return { diagnostics, activePkgs: [...activeDirs].sort() };
}

async function runGolangci(input: Input, modDir: string, env: NodeJS.ProcessEnv, activePkgs: string[]) {
    let raw: Awaited<ReturnType<typeof analyzeRaw>>;
    try {
        raw = await analyzeRaw(
            input,
            "golangci-lint",
            [
                "run",
                "--config",
                join(import.meta.dirname, "golangci.yml"),
                "--allow-parallel-runners",
                "--output.json.path",
                "stdout",
                "--output.text.path",
                "",
                "--show-stats=false",
                ...activePkgs,
            ],
            [0, 1],
            { cwd: modDir, env },
        );
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(formatGoError(message), { cause: error });
    }
    const parsed = golangciReport.parse(JSON.parse(raw.stdout));
    const issues = parsed.Issues ?? [];
    if (raw.exitCode === 1 && issues.length === 0) {
        throw new Error(formatGoError(raw.stderr.trim() || "golangci-lint exited 1 with no reported issues."));
    }
    return issues;
}

async function lintModule(input: Input, root: string, modRel: string, paths: string[]) {
    const modDir = realpathSync(join(root, modRel));
    const pkgArgs = [...new Set(paths.map((path) => packageArg(modDir, dirname(join(root, path)))))].sort();
    const env = offlineEnv(modDir, findWorkspaceFile(root, modRel));
    const listed = await analyzeRaw(input, "go", ["list", "-e", "-json", ...pkgArgs], [0, 1], { cwd: modDir, env });
    if (!listed.stdout.trim()) {
        throw new Error(formatGoError(listed.stderr.trim() || "go list failed for " + modRel));
    }
    const packages = parseJsonStream(listed.stdout, goListPackage);
    const { diagnostics, activePkgs } = classifyPackages(root, modDir, new Set(paths), packages);
    if (!activePkgs.length) return diagnostics;

    for (const issue of await runGolangci(input, modDir, env, activePkgs)) {
        const path = relative(root, resolve(modDir, issue.Pos.Filename));
        diagnostics.push({
            path,
            line: issue.Pos.Line || 1,
            column: issue.Pos.Column || undefined,
            severity: issue.FromLinter === "typecheck" ? "incomplete" : "error",
            rule: "golangci-lint(" + issue.FromLinter + ")",
            message: issue.Text,
        });
    }
    return diagnostics;
}

export async function goLint(input: Input): Promise<Diagnostic[]> {
    const root = realpathSync(input.dir);
    const byModule = new Map<string, string[]>();
    for (const path of input.paths) {
        const mod = findModuleRoot(root, path);
        if (mod === null) {
            throw new Error(
                "Missing go.mod for " + path + ". Include go.mod in the repository or stage it with the Go files.",
            );
        }
        const list = byModule.get(mod) ?? [];
        list.push(path);
        byModule.set(mod, list);
    }
    const diagnostics: Diagnostic[] = [];
    for (const [mod, paths] of byModule) {
        diagnostics.push(...await lintModule(input, root, mod, paths));
    }
    return diagnostics;
}

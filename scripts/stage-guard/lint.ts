import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import type { Check, Diagnostic, Input, Report } from "./analyzer.ts";
import { complexity, resolveComplexityGrowth } from "./complexity.ts";
import { oxlint, ruff, scanFindings, shellCheck, slopScan, swiftLint } from "./external.ts";
import type { Repository } from "./git.ts";
import { goLint } from "./go.ts";
import { type LintProject, lintProjects } from "./projects.ts";
import { rustCovers, rustLint } from "./rust.ts";
import { suppressions } from "./suppressions.ts";
import {
    diffBase,
    javascript,
    type Lines,
    measured,
    scanIgnores,
    select,
    type Selection,
    shell,
    snapshot,
    typescript,
} from "./scope.ts";

export type Suite = "lint" | "scan" | "canonical" | "conditions";

async function scanChanges(
    input: Input,
    repo: Repository,
    selection: Selection,
    lines: Lines,
    projects: () => LintProject[],
): Promise<Report> {
    const report = await slopScan(input, scanIgnores(repo, selection.source));
    const diagnostics = scanFindings(input, report, projects());
    const renamed: Lines = new Map();
    for (const { path, line } of diagnostics) {
        const change = lines.get(path);
        if (!change || change === "whole" || change.added.has(line)) continue;
        if (change.from !== path && javascript.has(extname(change.from))) renamed.set(change.from, "whole");
    }
    // The scanner's file list reflects both its own exclusions and Git attributes at that revision.
    if (!renamed.size) return { diagnostics, covers: () => false };
    const base = diffBase(repo, selection.diff);
    const temp = mkdtempSync(join(input.temp, "before-"));
    const dir = snapshot(repo, base, renamed, join(temp, "snapshot"));
    const previous = await slopScan({ ...input, dir, temp }, scanIgnores(repo, base));
    const files = new Set(previous.files.map((file) => file.path));
    return { diagnostics, covers: (from) => files.has(from) };
}

function externalChecks(input: Input, repo: Repository, selection: Selection, lines: Lines, scan: Check["run"]) {
    const checks: Check[] = [];
    function add(
        name: string,
        suffixes: Set<string> | null,
        run: (group: Input) => Promise<Diagnostic[]>,
        options: { trackComplexity?: boolean; covers?: Report["covers"] } = {},
    ) {
        const defaultCovers = (path: string) => suffixes === null || suffixes.has(extname(path));
        const covers = options.covers ?? defaultCovers;
        const paths = input.paths.filter(defaultCovers);
        if (!paths.length) return;
        checks.push({
            name,
            run: async () => {
                const diagnostics = await run({ ...input, paths });
                return {
                    diagnostics: options.trackComplexity
                        ? await resolveComplexityGrowth(diagnostics, covers, input, repo, selection, lines, run)
                        : diagnostics,
                    covers,
                };
            },
        });
    }
    const sameSuffix = (from: string, to: string) => extname(from) === extname(to);
    if (input.paths.some((path) => javascript.has(extname(path)))) {
        checks.push({ name: "slop-scan", run: scan });
    }
    add("oxlint", javascript, oxlint, { trackComplexity: true });
    add("cccc", measured, complexity, { trackComplexity: true, covers: sameSuffix });
    add("ruff", new Set([".py"]), ruff, { trackComplexity: true });
    add("shellcheck", shell, shellCheck);
    add("swiftlint", new Set([".swift"]), swiftLint, { trackComplexity: true });
    add("golangci-lint", new Set([".go"]), goLint);
    add("ast-grep-rust", new Set([".rs"]), rustLint, { covers: rustCovers });
    add("suppressions", null, suppressions, { covers: sameSuffix });
    return checks;
}

function applicable(
    input: Input,
    repo: Repository,
    selection: Selection,
    lines: Lines,
    suite: Suite,
    config?: string,
) {
    const checks: Check[] = [];
    const typed = input.paths.filter((path) => typescript.has(extname(path)));
    let groups: LintProject[] | undefined;
    const projects = () => groups ??= [...lintProjects(repo, input.dir, typed)];
    if (suite === "scan" || suite === "lint") {
        const scan = () => scanChanges(input, repo, selection, lines, projects);
        checks.push(...externalChecks(input, repo, selection, lines, scan));
    }
    if (suite !== "canonical" && typed.length) {
        checks.push({
            name: "typescript-eslint",
            run: async () => {
                const mod = await import("./conditions.ts");
                return suite === "conditions"
                    ? mod.conditions({ ...input, paths: typed }, repo, config)
                    : mod.typedLint(input.dir, projects(), suite);
            },
        });
    }
    const candidates = input.paths.filter((path) => typescript.has(extname(path)) || path.endsWith(".py"));
    if ((suite === "lint" || suite === "canonical") && candidates.length) {
        checks.push({
            name: "canonical-path",
            run: async () => {
                const { canonical } = await import("./canonical.ts");
                return canonical({ ...input, paths: candidates }, repo.root, config);
            },
        });
    }
    return checks;
}

function inScope(lines: Lines, item: Diagnostic, covers: Report["covers"]) {
    const changed = lines.get(item.path);
    if (!changed) return false;
    if (changed === "whole" || item.alwaysInScope) return true;
    if (item.line > 0 && changed.from !== item.path && !covers(changed.from, item.path, item.rule)) return true;
    if (item.evidenceLines?.some((line) => changed.added.has(line))) return true;
    const removed = changed.removedBefore.get(item.line);
    if (removed && item.previousReason?.(removed)) return true;
    for (let line = item.line; line <= (item.endLine ?? item.line); line++) {
        if (changed.added.has(line)) return true;
    }
    return false;
}

function format(item: Diagnostic) {
    const { path, rule, severity, line, column, message } = item;
    if (rule.startsWith("CPL")) return rule + " " + path + ":" + line + ":" + column + " " + message;
    if (column) return path + ":" + line + ":" + column + " " + message + " (" + rule + ")";
    return [path + ":" + line, severity, rule, message].join("\t");
}

function reportFindings({ diagnostics, covers }: Report, lines: Lines) {
    const notices = new Set<string>();
    let status = 0;
    for (const item of diagnostics) {
        if (item.severity === "incomplete") {
            console.error(format(item));
            status = 2;
            continue;
        }
        if (item.severity === "notice") {
            notices.add(item.message);
            continue;
        }
        if (item.line === 0 && lines.get(item.path) !== "whole") notices.add(item.message);
        if (!inScope(lines, item, covers)) continue;
        console.log(format(item));
        if (item.rule.startsWith("cccc(") && item.severity === "warning") continue;
        status = Math.max(1, status);
    }
    for (const notice of notices) console.warn("WARNING: " + notice);
    return status;
}

async function runChecks(checks: Check[], lines: Lines) {
    const reports = await Promise.allSettled(checks.map((check) => check.run()));
    let status = 0;
    for (const [index, result] of reports.entries()) {
        if (result.status === "rejected") {
            console.error(checks[index].name + ": " + String(result.reason));
            status = 2;
        } else {
            status = Math.max(status, reportFindings(result.value, lines));
        }
    }
    return status;
}

export async function lint(
    repo: Repository,
    selection: Selection,
    suite: Suite,
    config?: string,
    warnOnly?: (path: string) => boolean,
) {
    const lines = select(repo, selection);
    if (!lines.size) return 0;
    const temp = realpathSync(mkdtempSync(join(tmpdir(), "stage-guard-")));
    const controller = new AbortController();
    const cancel = () => controller.abort(new Error("Stage Guard interrupted"));
    process.once("SIGINT", cancel);
    process.once("SIGTERM", cancel);
    try {
        const dir = snapshot(repo, selection.source, lines, join(temp, "snapshot"));
        const required: Lines = new Map();
        const warnings: Lines = new Map();
        for (const [path, changed] of lines) {
            const group = warnOnly?.(path) ? warnings : required;
            group.set(path, changed);
        }

        const run = async (group: Lines) => {
            const input = { dir, temp, paths: [...group.keys()], signal: controller.signal };
            const checks = applicable(input, repo, selection, group, suite, config);
            const status = await runChecks(checks, group);
            controller.signal.throwIfAborted();
            return status;
        };
        const status = required.size ? await run(required) : 0;
        if (warnings.size) {
            console.warn(
                "WARNING: findings and checker errors do not block staging for " + [...warnings.keys()].join(", "),
            );
            await run(warnings);
        }
        return status;
    } finally {
        process.off("SIGINT", cancel);
        process.off("SIGTERM", cancel);
        rmSync(temp, { recursive: true, force: true });
    }
}

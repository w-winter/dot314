import { mkdtempSync, readFileSync } from "node:fs";
import { extname, join, relative } from "node:path";
import ts from "typescript";
import { z } from "zod";
import { analyze, type ComplexityInfo, type Diagnostic, type Input, readConfig, type Report } from "./analyzer.ts";
import type { Repository } from "./git.ts";
import { diffBase, type FileChange, type Hunk, javascript, type Lines, type Selection, snapshot } from "./scope.ts";

const tiers = z.array(z.strictObject({ max: z.int().nonnegative(), severity: z.enum(["warning", "error"]) }))
    .nonempty();
const limits = z.strictObject({ cognitive: tiers, cyclomatic: tiers });
type Rules = z.infer<typeof limits>;
const measurement = z.object({
    name: z.string(),
    line: z.int().positive(),
    cognitive: z.int().nonnegative(),
    cyclomatic: z.int().nonnegative(),
    get children(): z.ZodOptional<z.ZodArray<typeof measurement>> {
        return z.array(measurement).optional();
    },
});
type Score = z.infer<typeof measurement>;
const report = z.object({
    summary: z.union([
        z.object({ parse_error_count: z.literal(0) }),
        z.object({ parse_error_count: z.int().positive(), parse_error_files: z.array(z.string()).nonempty() }),
    ]),
    files: z.array(z.object({ path: z.string(), functions: z.array(measurement) })),
});

export function complexityRules() {
    const file = process.env.SLOP_COMPLEXITY_CONFIG ?? join(import.meta.dirname, "complexity_rules.json");
    const rules = readConfig(file, limits);
    for (const thresholds of [rules.cognitive, rules.cyclomatic]) {
        thresholds.sort((a, b) => Number(b.severity === "error") - Number(a.severity === "error") || b.max - a.max);
    }
    return rules;
}

function checkFunctions(path: string, functions: Score[], rules: Rules) {
    const diagnostics: Diagnostic[] = [];
    const metrics: (keyof Rules)[] = ["cognitive"];
    if ([".go", ".rs"].includes(extname(path))) metrics.push("cyclomatic");
    for (const fn of functions) {
        if (fn.children) diagnostics.push(...checkFunctions(path, fn.children, rules));
        for (const metric of metrics) {
            const threshold = rules[metric].find((tier) => fn[metric] > tier.max);
            if (!threshold) continue;
            diagnostics.push({
                path,
                line: fn.line,
                severity: threshold.severity,
                rule: "cccc(" + metric + "-complexity)",
                message: "Function " + fn.name + " has " + metric + " complexity " + fn[metric] +
                    "; maximum allowed is " + threshold.max + ".",
                complexity: { metric: "cccc:" + metric, score: fn[metric], name: fn.name },
            });
        }
    }
    return diagnostics;
}

export async function complexity(input: Input) {
    const rules = complexityRules();
    if (!input.paths.length) return [];
    const paths = input.paths.map((path) => join(input.dir, path));
    const { files, summary } = await analyze(input, "cccc", ["--no-config", "--no-cache", ...paths], report);
    if ("parse_error_files" in summary) {
        const failed = summary.parse_error_files.map((path) => relative(input.dir, path));
        throw new Error("Cannot parse " + failed.join(", ") + ". Check the syntax and the installed cccc version.");
    }
    const missing = new Set(paths);
    for (const file of files) {
        if (!missing.delete(file.path)) throw new Error("Unexpected report for " + file.path);
    }
    if (missing.size) throw new Error("No measurements for " + [...missing].join(", "));
    return files.flatMap((file) => checkFunctions(relative(input.dir, file.path), file.functions, rules));
}

type MappedLine =
    | { kind: "unchanged"; oldLine: number }
    | { kind: "inserted" }
    | { kind: "replaced"; oldStart: number; oldEnd: number; newStart: number; newCount: number };

function mapLineToBase(hunks: Hunk[], newLine: number): MappedLine {
    let offset = 0;
    for (const hunk of hunks) {
        if (hunk.newCount === 0) {
            if (newLine <= hunk.newStart) return { kind: "unchanged", oldLine: newLine - offset };
            offset -= hunk.oldCount;
            continue;
        }
        if (newLine < hunk.newStart) return { kind: "unchanged", oldLine: newLine - offset };
        if (newLine < hunk.newStart + hunk.newCount) {
            if (hunk.oldCount === 0) return { kind: "inserted" };
            return {
                kind: "replaced",
                oldStart: hunk.oldStart,
                oldEnd: hunk.oldStart + hunk.oldCount - 1,
                newStart: hunk.newStart,
                newCount: hunk.newCount,
            };
        }
        offset += hunk.newCount - hunk.oldCount;
    }
    return { kind: "unchanged", oldLine: newLine - offset };
}

function collectJsDeclaredNames(path: string, content: string, added: Set<number>): Set<string> {
    const names = new Set<string>();
    const source = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node) => {
        if (ts.isFunctionLike(node) && added.has(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1)) {
            if (node.name && ts.isIdentifier(node.name)) names.add(node.name.text);
            else if (ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)) names.add(node.parent.name.text);
            else if (ts.isPropertyAssignment(node.parent) && ts.isIdentifier(node.parent.name)) names.add(node.parent.name.text);
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return names;
}

function collectNativeDeclaredNames(ext: string, content: string): Set<string> {
    const pattern = ext === ".py"
        ? /^[ \t]*(?:async[ \t]+)?def[ \t]+([A-Za-z_][A-Za-z0-9_]*)\b/gmu
        : ext === ".swift"
        ? /\bfunc[ \t]+([A-Za-z_][A-Za-z0-9_]*)\b/gu
        : ext === ".go"
        ? /^func[ \t]+(?:\([^)]*\)[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)\b/gmu
        : /\bfn[ \t]+([A-Za-z_][A-Za-z0-9_]*)\b/gu;
    const names = new Set<string>();
    for (const match of content.matchAll(pattern)) names.add(match[1]);
    return names;
}

function changedDeclarations(dir: string, path: string, added: Set<number>) {
    const content = readFileSync(join(dir, path), "utf8");
    const ext = extname(path);
    const lines = content.split("\n");
    const names = javascript.has(ext)
        ? collectJsDeclaredNames(path, content, added)
        : collectNativeDeclaredNames(ext, [...added].map((line) => lines[line - 1]).join("\n"));
    const lineCount = content.endsWith("\n") ? lines.length - 1 : lines.length;
    return { names, lineCount };
}

type Measured = Diagnostic & { complexity: ComplexityInfo };

function isMeasurement(item: Diagnostic): item is Measured {
    return item.complexity !== undefined;
}

function matchDeclaration(
    item: Measured,
    change: FileChange,
    base: Measured[],
    declarations: Map<string, ReturnType<typeof changedDeclarations>>,
    dir: string,
) {
    const mapped = mapLineToBase(change.hunks, item.line);
    if (mapped.kind === "inserted") return;
    const { metric, name } = item.complexity;
    if (mapped.kind === "unchanged") {
        return base.find((prior) =>
            prior.line === mapped.oldLine && prior.complexity.metric === metric && prior.complexity.name === name
        );
    }

    const candidates = base.filter((prior) =>
        prior.complexity.metric === metric && prior.line >= mapped.oldStart && prior.line <= mapped.oldEnd
    );
    // Measure both declarations from the next unchanged line, even if a header shifted the function.
    const firstUnchanged = mapped.newStart + mapped.newCount;
    const aligned = mapped.oldEnd + 1 - (firstUnchanged - item.line);
    if (!name) return candidates.find((prior) => !prior.complexity.name && prior.line === aligned);
    const exact = candidates.find((prior) => prior.complexity.name === name);
    if (exact) return exact;

    const prior = candidates.find((candidate) => candidate.line === aligned);
    if (!prior?.complexity.name) return;
    let edits = declarations.get(item.path);
    if (!edits) {
        edits = changedDeclarations(dir, item.path, change.added);
        declarations.set(item.path, edits);
    }
    // A reintroduced declaration with the old name owns the baseline, not its new neighbor.
    if (firstUnchanged <= edits.lineCount && !edits.names.has(prior.complexity.name)) return prior;
}

function needsBaseCheck({ path, rule }: Measured, lines: Lines, covers: Report["covers"]) {
    const change = lines.get(path);
    if (!change || change === "whole" || change.newlyAdded) return null;
    if (change.from !== path && !covers(change.from, path, rule)) return null;
    return change;
}

async function measureBaseByPath(
    baseTargets: Lines,
    input: Input,
    repo: Repository,
    selection: Selection,
    measureBase: (baseInput: Input) => Promise<Diagnostic[]>,
) {
    if (!baseTargets.size) return new Map<string, Measured[]>();
    const base = diffBase(repo, selection.diff);
    const temp = mkdtempSync(join(input.temp, "complexity-base-"));
    const dir = snapshot(repo, base, baseTargets, join(temp, "snapshot"));
    const paths = [...baseTargets.keys()];
    if (!paths.length) return new Map<string, Measured[]>();
    const baseFindings = await measureBase({ ...input, dir, temp, paths });
    return Map.groupBy(baseFindings.filter(isMeasurement), (item) => item.path);
}

export async function resolveComplexityGrowth(
    diagnostics: Diagnostic[],
    covers: Report["covers"],
    input: Input,
    repo: Repository,
    selection: Selection,
    lines: Lines,
    measureBase: (baseInput: Input) => Promise<Diagnostic[]>,
): Promise<Diagnostic[]> {
    const complex = diagnostics.filter(isMeasurement);
    if (!complex.length) return diagnostics;

    const baseTargets: Lines = new Map();
    for (const item of complex) {
        const change = needsBaseCheck(item, lines, covers);
        if (change) baseTargets.set(change.from, "whole");
    }

    const baseByPath = await measureBaseByPath(baseTargets, input, repo, selection, measureBase);
    const declarations = new Map<string, ReturnType<typeof changedDeclarations>>();
    const kept = diagnostics.filter((item) => item.complexity === undefined);

    for (const item of complex) {
        const change = needsBaseCheck(item, lines, covers);
        if (!change) {
            kept.push(item);
            continue;
        }
        const base = baseByPath.get(change.from) ?? [];
        const prior = matchDeclaration(item, change, base, declarations, input.dir);
        if (prior) base.splice(base.indexOf(prior), 1);
        if (!prior || item.complexity.score > prior.complexity.score) {
            kept.push({ ...item, alwaysInScope: true });
        }
    }
    return kept;
}

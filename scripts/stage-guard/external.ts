import { readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { AccessKind, getAccessKind } from "ts-api-utils";
import ts from "typescript";
import { z } from "zod";
import { analyze, type Diagnostic, type Input, tools } from "./analyzer.ts";
import type { LintProject } from "./projects.ts";

const line = z.int().positive();
const text = z.string();
const shellReport = z.array(z.object({ line, file: text, level: text, code: z.int(), message: text }));
const swiftReport = z.array(z.object({ line, file: text, severity: text, rule_id: text, reason: text }));
const ruffReport = z.array(z.object({ filename: text, code: text, location: z.object({ row: line }), message: text }));
const scanReport = z.object({
    files: z.array(z.object({ path: text })),
    findings: z.array(z.object({
        ruleId: text,
        severity: text,
        message: text,
        locations: z.array(z.object({ path: text, line })),
    })),
});
const oxlintReport = z.object({
    diagnostics: z.array(z.object({
        filename: text,
        code: text.optional(),
        severity: text,
        message: text,
        labels: z.array(z.object({ span: z.object({ line }) })),
    })),
    number_of_files: z.int(),
});

function absolutePaths(input: Input) {
    return input.paths.map((path) => join(input.dir, path));
}

export async function shellCheck(input: Input) {
    const results = await analyze(input, "shellcheck", ["--format=json", ...absolutePaths(input)], shellReport, [0, 1]);
    return results.map((item) => ({
        path: relative(input.dir, item.file),
        line: item.line,
        severity: item.level,
        rule: "SC" + item.code,
        message: item.message,
    }));
}

const SWIFT_FORCE_GUIDANCE = new Set(["force_try", "force_unwrapping", "force_cast"]);

function parseSwiftComplexity(dir: string, cache: Map<string, string[]>, path: string, ruleId: string, line: number, reason: string) {
    if (ruleId !== "cyclomatic_complexity") return undefined;
    const scoreMatch = /currently complexity is (\d+)/u.exec(reason);
    if (!scoreMatch) return undefined;
    let lines = cache.get(path);
    if (!lines) {
        lines = readFileSync(join(dir, path), "utf8").split("\n");
        cache.set(path, lines);
    }
    const decl = lines[line - 1] ?? "";
    const nameMatch = /\bfunc\s+([A-Za-z_][A-Za-z0-9_]*)/u.exec(decl);
    return { metric: "swiftlint:cyclomatic_complexity", score: Number(scoreMatch[1]), name: nameMatch?.[1] };
}

export async function swiftLint(input: Input) {
    const results = await analyze(
        input,
        "swiftlint",
        [
            "lint",
            "--config",
            join(import.meta.dirname, "swiftlint.yml"),
            "--working-directory",
            input.dir,
            "--quiet",
            "--reporter",
            "json",
            "--no-cache",
            ...absolutePaths(input),
        ],
        swiftReport,
        [0, 2],
    );
    const linesCache = new Map<string, string[]>();
    return results.map((item) => {
        const path = relative(input.dir, item.file);
        return {
            path,
            line: item.line,
            severity: item.severity.toLowerCase(),
            rule: item.rule_id,
            message: SWIFT_FORCE_GUIDANCE.has(item.rule_id)
                ? item.reason +
                    ". Propagate or handle the failure explicitly rather than replacing it with an arbitrary silent default, or document the invariant with // swiftlint:disable:next " +
                    item.rule_id + " - <reason>."
                : item.reason,
            complexity: parseSwiftComplexity(input.dir, linesCache, path, item.rule_id, item.line, item.reason),
        };
    });
}

function parseRuffComplexity(code: string, message: string) {
    if (code !== "C901") return undefined;
    const match = /^`([^`]+)` is too complex \((\d+) >/u.exec(message);
    if (!match) return undefined;
    return { metric: "ruff:C901", name: match[1], score: Number(match[2]) };
}

export async function ruff(input: Input) {
    const results = await analyze(
        input,
        "ruff",
        [
            "check",
            "--config",
            join(import.meta.dirname, "ruff.toml"),
            "--no-cache",
            "--output-format",
            "json",
            ...absolutePaths(input),
        ],
        ruffReport,
        [0, 1],
    );
    return results.map((item) => ({
        path: relative(input.dir, item.filename),
        line: item.location.row,
        severity: "error",
        rule: item.code,
        message: item.message,
        complexity: parseRuffComplexity(item.code, item.message),
    }));
}

function unwrapExpr(expr: ts.Expression): ts.Expression {
    let current = expr;
    while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isSatisfiesExpression(current)) {
        current = current.expression;
    }
    return current;
}

function causePropertyName(name: ts.PropertyName): string | null {
    if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
    return null;
}

function isBoundIdentifier(expr: ts.Expression, boundName: string): boolean {
    const value = unwrapExpr(expr);
    return ts.isIdentifier(value) && value.text === boundName;
}

function objectPreservesCause(literal: ts.ObjectLiteralExpression, boundName: string): boolean {
    let preserved = false;
    for (const prop of literal.properties) {
        if (ts.isSpreadAssignment(prop)) {
            preserved = false;
        } else if (ts.isShorthandPropertyAssignment(prop)) {
            if (prop.name.text === "cause") preserved = boundName === "cause";
        } else if (ts.isPropertyAssignment(prop)) {
            if (ts.isComputedPropertyName(prop.name)) preserved = false;
            else if (causePropertyName(prop.name) === "cause") preserved = isBoundIdentifier(prop.initializer, boundName);
        } else if (ts.isComputedPropertyName(prop.name) || causePropertyName(prop.name) === "cause") {
            preserved = false;
        }
    }
    return preserved;
}

function errorOptionsIndex(name: string) {
    if (name === "AggregateError") return 2;
    if (["Error", "TypeError", "RangeError", "SyntaxError", "URIError", "EvalError", "ReferenceError"].includes(name)) {
        return 1;
    }
}

function assignsOtherField(statement: ts.Statement) {
    if (!ts.isExpressionStatement(statement) || !ts.isBinaryExpression(statement.expression)) return false;
    const { left, operatorToken, right } = statement.expression;
    return operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(left) &&
        left.expression.kind === ts.SyntaxKind.ThisKeyword && left.name.text !== "cause" &&
        (ts.isIdentifier(right) || ts.isLiteralExpression(right));
}

function forwardedOptionsIndex(declaration: ts.ClassLikeDeclaration) {
    const base = declaration.heritageClauses?.find((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword);
    const parent = base?.types[0].expression;
    if (!parent || !ts.isIdentifier(parent)) return;
    if (declaration.members.some((member) =>
        member.name && (ts.isComputedPropertyName(member.name) || causePropertyName(member.name) === "cause")
    )) return;
    const index = errorOptionsIndex(parent.text);
    const ctor = declaration.members.find(ts.isConstructorDeclaration);
    if (!ctor) return index;
    if (!ctor.body || !ctor.body.statements.slice(1).every(assignsOtherField)) return;
    const first = ctor.body.statements.at(0);
    if (index === undefined || !first || !ts.isExpressionStatement(first)) return;
    const call = first.expression;
    if (!ts.isCallExpression(call) || call.expression.kind !== ts.SyntaxKind.SuperKeyword) return;
    if (call.arguments.slice(0, index).some(ts.isSpreadElement)) return;
    const options = call.arguments.at(index);
    if (!options || !ts.isIdentifier(options)) return;
    return ctor.parameters.findIndex((param) => ts.isIdentifier(param.name) && param.name.text === options.text);
}

function optionsIndexForError(thrown: ts.NewExpression | ts.CallExpression, program: ts.Program | undefined) {
    if (program) {
        const checker = program.getTypeChecker();
        const declaration = checker.getTypeAtLocation(thrown).getSymbol()?.valueDeclaration;
        if (declaration && ts.isClassLike(declaration)) return forwardedOptionsIndex(declaration);
        const signature = checker.getResolvedSignature(thrown)?.declaration;
        if (!signature || !program.isSourceFileDefaultLibrary(signature.getSourceFile())) return;
        const owner = signature.parent;
        if (ts.isInterfaceDeclaration(owner)) return errorOptionsIndex(owner.name.text.replace(/Constructor$/, ""));
        return;
    }
    const target = unwrapExpr(thrown.expression);
    if (!ts.isIdentifier(target)) return;
    const local = thrown.getSourceFile().statements.find((statement) =>
        ts.isClassDeclaration(statement) && statement.name?.text === target.text
    );
    if (local && ts.isClassDeclaration(local)) return forwardedOptionsIndex(local);
    return errorOptionsIndex(target.text);
}

function reassignsBinding(block: ts.Block, name: string) {
    function writes(node: ts.Node): boolean {
        if (ts.isIdentifier(node) && node.text === name && (getAccessKind(node) & AccessKind.Write)) return true;
        return ts.forEachChild(node, writes) === true;
    }
    return writes(block);
}

function preservesCause(clause: ts.CatchClause, statement: ts.ThrowStatement, program: ts.Program | undefined) {
    const binding = clause.variableDeclaration?.name;
    if (!binding || !ts.isIdentifier(binding) || reassignsBinding(clause.block, binding.text)) return false;
    const thrown = unwrapExpr(statement.expression);
    if (ts.isIdentifier(thrown)) return thrown.text === binding.text;
    if (!ts.isNewExpression(thrown) && !ts.isCallExpression(thrown)) return false;
    const args = thrown.arguments;
    const index = optionsIndexForError(thrown, program);
    if (!args || index === undefined || index < 0 || args.length <= index) return false;
    if (args.slice(0, index + 1).some(ts.isSpreadElement)) return false;
    const options = unwrapExpr(args[index]);
    return ts.isObjectLiteralExpression(options) && objectPreservesCause(options, binding.text);
}

interface CatchEvidence {
    preserved: boolean;
    lines: number[];
}

// slop-scan points at the try keyword. Oxlint points at the throw, including for AggregateError.
function catchEvidence(source: ts.SourceFile, program: ts.Program | undefined, location: "try" | "throw") {
    const byLine = new Map<number, CatchEvidence>();
    const lineOf = (pos: number) => source.getLineAndCharacterOfPosition(pos).line + 1;
    function record(target: ts.Node, preserved: boolean, statement?: ts.ThrowStatement) {
        const line = lineOf(target.getStart(source));
        const entry = byLine.get(line) ?? { preserved: true, lines: [] };
        entry.preserved &&= preserved;
        if (statement && !preserved) {
            for (let i = lineOf(statement.getStart(source)); i <= lineOf(statement.end); i++) entry.lines.push(i);
        }
        byLine.set(line, entry);
    }
    function visit(node: ts.Node) {
        if (ts.isTryStatement(node) && node.catchClause && location === "try") {
            const statements = node.catchClause.block.statements;
            if (statements.length === 1 && ts.isThrowStatement(statements[0])) {
                record(node, preservesCause(node.catchClause, statements[0], program), statements[0]);
            } else record(node, false);
        }
        if (location === "throw" && ts.isThrowStatement(node) && ts.isBlock(node.parent) && ts.isCatchClause(node.parent.parent)) {
            record(node, preservesCause(node.parent.parent, node, program));
        }
        ts.forEachChild(node, visit);
    }
    visit(source);
    return byLine;
}

function causeAt(dir: string, location: "try" | "throw", projects: LintProject[]) {
    const programs = new Map<string, ts.Program>();
    for (const project of projects) {
        for (const path of project.files) programs.set(path, project.program);
    }
    const evidence = new Map<string, Map<number, CatchEvidence>>();
    return (path: string, line: number) => {
        let entries = evidence.get(path);
        if (!entries) {
            const program = programs.get(path);
            const source = program ? program.getSourceFile(join(dir, path)) :
                ts.createSourceFile(path, readFileSync(join(dir, path), "utf8"), ts.ScriptTarget.Latest, true);
            if (!source) throw new Error("Missing TypeScript input: " + path);
            entries = catchEvidence(source, program, location);
            evidence.set(path, entries);
        }
        return entries.get(line);
    };
}

export async function slopScan(input: Input, ignores: string[]) {
    const args = ["scan", ".", "--json", ...ignores.flatMap((path) => ["--ignore", path])];
    return analyze(input, join(tools, "slop-scan"), args, scanReport);
}

export function scanFindings(input: Input, report: z.infer<typeof scanReport>, projects: LintProject[]) {
    const cause = causeAt(input.dir, "try", projects);
    const targets = new Set(input.paths);
    const diagnostics: Diagnostic[] = [];
    for (const { ruleId: rule, locations, severity, message } of report.findings) {
        for (const { path, line } of locations) {
            if (!targets.has(path)) continue;
            const item: Diagnostic = { path, line, rule, severity, message };
            if (rule === "defensive.error-obscuring") {
                const rethrow = cause(path, line);
                if (rethrow?.preserved) continue;
                item.evidenceLines = rethrow?.lines;
            }
            diagnostics.push(item);
        }
    }
    return diagnostics;
}

function tsFunctionNameOnLine(dir: string, cache: Map<string, ts.SourceFile>, path: string, line: number): string | undefined {
    let source = cache.get(path);
    if (!source) {
        source = ts.createSourceFile(path, readFileSync(join(dir, path), "utf8"), ts.ScriptTarget.Latest, true);
        cache.set(path, source);
    }
    let found: string | undefined;
    const visit = (node: ts.Node) => {
        if (found) return;
        if (ts.isFunctionLike(node) && source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 === line) {
            if (node.name && ts.isIdentifier(node.name)) found = node.name.text;
            else if (ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)) found = node.parent.name.text;
            else if (ts.isPropertyAssignment(node.parent) && ts.isIdentifier(node.parent.name)) found = node.parent.name.text;
            return;
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
}

function parseOxlintComplexity(
    dir: string,
    sources: Map<string, ts.SourceFile>,
    path: string,
    line: number,
    rule: string,
    message: string,
) {
    if (rule === "eslint(complexity)") {
        const scoreMatch = /has a complexity of (\d+)/u.exec(message);
        if (!scoreMatch) return undefined;
        const nameMatch = /(?:function|method)\s+[`'"]([^`'"]+)[`'"]/iu.exec(message);
        return { metric: rule, score: Number(scoreMatch[1]), name: nameMatch?.[1] ?? tsFunctionNameOnLine(dir, sources, path, line) };
    }
    if (rule === "sonarjs(cognitive-complexity)") {
        const scoreMatch = /Cognitive Complexity from (\d+) to/u.exec(message);
        if (!scoreMatch) return undefined;
        return { metric: rule, score: Number(scoreMatch[1]), name: tsFunctionNameOnLine(dir, sources, path, line) };
    }
    return undefined;
}

export async function oxlint(input: Input) {
    const result = await analyze(
        input,
        join(tools, "oxlint"),
        [
            "--config",
            join(import.meta.dirname, "oxlint.json"),
            "--format",
            "json",
            "--disable-nested-config",
            "--no-ignore",
            ...absolutePaths(input),
        ],
        oxlintReport,
        [0, 1],
    );
    if (result.number_of_files !== input.paths.length) throw new Error("Oxlint did not check every requested file.");
    const sources = new Map<string, ts.SourceFile>();
    const cause = causeAt(input.dir, "throw", []);
    return result.diagnostics.flatMap((item) => {
        const rule = item.code;
        if (!rule || !item.labels.length) throw new Error(item.filename + ": " + item.message);
        const path = relative(input.dir, resolve(input.dir, item.filename));
        // Oxlint 1.78 checks the second argument even for AggregateError, whose options come third.
        const labels = item.labels.filter(({ span }) =>
            rule !== "eslint(preserve-caught-error)" || !cause(path, span.line)?.preserved
        );
        return labels.map((label) => ({
            path,
            line: label.span.line,
            severity: item.severity,
            rule,
            message: item.message,
            complexity: parseOxlintComplexity(input.dir, sources, path, label.span.line, rule, item.message),
        }));
    });
}

import { existsSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import ts from "typescript";
import { z } from "zod";
import { analyze, type Diagnostic, type Input, readConfig } from "./analyzer.ts";
import { included } from "./paths.ts";
import { typescript } from "./scope.ts";
import { stripComment } from "./suppressions.ts";

const structural = new Set(["legacy", "compat", "fallback", "deprecated", "migration", "shim", "adapter"]);
const words = z.array(z.string());
const config = z.object({
    include: words.default(["**/*.py", "**/*.ts", "**/*.tsx"]),
    exclude: words.default([
        "node_modules",
        ".venv",
        "dist",
        "build",
        "__pycache__",
        ".mypy_cache",
        ".pytest_cache",
        "generated",
        "__generated__",
        "vendor",
        "fixtures",
        "tests",
        "migrations",
    ].map((dir) => "**/" + dir + "/**")),
    compat_keywords: words.default([...structural, "backward", "previous", "old", "v1", "v2"]),
    suppression_prefix: z.string().min(1).default("compat-ok:"),
    min_reason_length: z.int().nonnegative().default(12),
});

const rawTerm = z.object({
    kind: z.enum(["id", "str"]),
    text: z.string(),
    line: z.int(),
    inResult: z.boolean(),
});
const rawDefault = z.object({
    lines: z.array(z.int()),
    inResult: z.boolean(),
    childIds: words,
    bindingIds: words,
});
const rawItem = z.object({
    rule: z.enum(["CPL001", "CPL002"]),
    path: z.string(),
    line: z.int(),
    column: z.int(),
    endLine: z.int(),
    statementLine: z.int(),
    terms: z.array(rawTerm),
    defaults: z.array(rawDefault),
});
const rawFile = z.object({
    path: z.string(),
    comments: z.record(z.string(), z.string()),
    items: z.array(rawItem),
});
type RawItem = z.infer<typeof rawItem>;
type RawFile = z.infer<typeof rawFile>;

const remapName = /^(old|new)(?:_|[A-Z])/;

function wordsIn(value: string) {
    return value.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
        .toLowerCase().split(/[^a-z0-9]+/);
}

function identifierMatch(id: string, keywords: Set<string>) {
    return !/^[A-Z][A-Z0-9_]*$/.test(id) && wordsIn(id).some((word) => structural.has(word) && keywords.has(word));
}

function stringMatch(value: string, keywords: Set<string>) {
    return wordsIn(value).some((word) => keywords.has(word));
}

function remapsNames(identifiers: string[]) {
    return identifiers.some((id) => /^old(?:_|[A-Z])/.test(id)) && identifiers.some((id) => /^new(?:_|[A-Z])/.test(id));
}

const defaults = new Set([
    ts.SyntaxKind.BarBarToken,
    ts.SyntaxKind.QuestionQuestionToken,
    ts.SyntaxKind.BarBarEqualsToken,
    ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

function defaultOperator(node: ts.Node) {
    if (ts.isConditionalExpression(node)) return node.questionToken;
    if (ts.isBinaryExpression(node) && defaults.has(node.operatorToken.kind)) return node.operatorToken;
}

function wrapsValue(node: ts.Node) {
    const parent = node.parent;
    if (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) return parent.expression === node;
    return ts.isParenthesizedExpression(parent) || ts.isAssertionExpression(parent) || ts.isNonNullExpression(parent) ||
        ts.isAwaitExpression(parent) || ts.isSatisfiesExpression(parent) || ts.isObjectLiteralExpression(parent);
}

// Follow the enclosing value, without collecting unrelated arguments or sibling properties.
function* bindingNames(node: ts.Node) {
    for (; !ts.isSourceFile(node); node = node.parent) {
        const parent = node.parent;
        if (wrapsValue(node)) continue;
        if (ts.isCallOrNewExpression(parent)) {
            if (parent.expression !== node) yield parent.expression;
            continue;
        }
        if (ts.isPropertyAssignment(parent)) {
            yield parent.name;
            continue;
        }
        if (ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isPropertyDeclaration(parent)) {
            yield parent.name;
        }
        if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) yield parent.left;
        break;
    }
}

function bindingIdentifiers(node: ts.Node): string[] {
    const names: string[] = [];
    const visit = (term: ts.Node) => {
        if (ts.isIdentifier(term)) names.push(term.text);
        ts.forEachChild(term, visit);
    };
    for (const target of bindingNames(node)) {
        if (!ts.isCallOrNewExpression(target.parent)) {
            visit(target);
            break;
        }
    }
    return names;
}

function branchResult(statement: ts.Statement) {
    if (ts.isBlock(statement) && statement.statements.length === 1) statement = statement.statements[0];
    if (ts.isReturnStatement(statement)) return statement.expression;
    if (!ts.isExpressionStatement(statement)) return;
    const value = statement.expression;
    if (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.EqualsToken) return value;
}

function collectTsTerms(node: ts.Node, result: ts.Node | undefined) {
    const terms: RawItem["terms"] = [];
    const defaultOps: RawItem["defaults"] = [];
    const source = node.getSourceFile();
    const lineOf = (term: ts.Node) => source.getLineAndCharacterOfPosition(term.getStart(source)).line + 1;

    function visit(term: ts.Node, inResult = false) {
        const start = terms.length;
        const operator = defaultOperator(term);
        if (ts.isIdentifier(term)) terms.push({ kind: "id", text: term.text, line: lineOf(term), inResult });
        if (ts.isStringLiteralLike(term)) terms.push({ kind: "str", text: term.text, line: lineOf(term), inResult });
        ts.forEachChild(term, (child) => visit(child, inResult));
        if (operator) {
            const childIds = terms.slice(start).filter((entry) => entry.kind === "id").map((entry) => entry.text);
            defaultOps.push({
                lines: [lineOf(operator)],
                inResult,
                childIds,
                bindingIds: inResult ? bindingIdentifiers(term) : [],
            });
        }
    }
    visit(node);
    for (const target of bindingNames(node)) visit(target);
    if (result) visit(result, true);
    return { terms, defaults: defaultOps };
}

function typescriptFile(dir: string, path: string): RawFile {
    const source = ts.createSourceFile(path, readFileSync(join(dir, path), "utf8"), ts.ScriptTarget.Latest, true);
    const comments: Record<string, string> = {};
    const items: RawItem[] = [];
    const position = (offset: number) => source.getLineAndCharacterOfPosition(offset);

    function add(rule: RawItem["rule"], node: ts.Node, target?: ts.Node) {
        const start = position(node.getStart(source));
        const owner = ts.findAncestor(
            node,
            (ancestor) => ts.isStatement(ancestor) || ts.isPropertyAssignment(ancestor),
        );
        items.push({
            statementLine: owner ? position(owner.getStart(source)).line + 1 : start.line + 1,
            rule,
            path,
            line: start.line + 1,
            column: start.character + 1,
            endLine: position(node.end).line + 1,
            ...collectTsTerms(node, target),
        });
    }

    function visit(node: ts.Node) {
        for (const comment of ts.getLeadingCommentRanges(source.text, node.pos) ?? []) {
            comments[String(position(comment.end).line + 1)] = source.text.slice(comment.pos, comment.end);
        }
        for (const comment of ts.getTrailingCommentRanges(source.text, node.end) ?? []) {
            comments[String(position(comment.pos).line + 1)] = source.text.slice(comment.pos, comment.end);
        }
        if (ts.isIfStatement(node)) add("CPL002", node.expression, branchResult(node.thenStatement));
        if (ts.isConditionalExpression(node)) add("CPL002", node);
        if (
            ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InKeyword &&
            ts.isStringLiteralLike(node.left)
        ) add("CPL002", node);
        if (defaultOperator(node)) add("CPL001", node);
        ts.forEachChild(node, visit);
    }
    visit(source);
    return { path, comments, items };
}

function addDefaultEvidence(item: RawItem, evidence: Set<number>) {
    for (const op of item.defaults) {
        if (!op.inResult) continue;
        if (op.childIds.some((id) => remapName.test(id)) || op.bindingIds.some((id) => remapName.test(id))) {
            for (const line of op.lines) evidence.add(line);
        }
    }
}

function collectEvidence(item: RawItem, keywords: Set<string>, isRemap: boolean): number[] {
    const evidence = new Set<number>();
    for (const term of item.terms) {
        if (!term.inResult) continue;
        const matchId = term.kind === "id" && (identifierMatch(term.text, keywords) || (isRemap && remapName.test(term.text)));
        const matchStr = term.kind === "str" && stringMatch(term.text, keywords);
        if (matchId || matchStr) evidence.add(term.line);
    }
    if (isRemap) addDefaultEvidence(item, evidence);
    return [...evidence];
}

function evaluateItem(item: RawItem, keywords: Set<string>) {
    const identifiers = item.terms.filter((term) => term.kind === "id").map((term) => term.text);
    const strings = item.terms.filter((term) => term.kind === "str").map((term) => term.text);
    const isRemap = item.defaults.length > 0 && remapsNames(identifiers);
    const matched = identifiers.some((id) => identifierMatch(id, keywords)) ||
        strings.some((value) => stringMatch(value, keywords)) ||
        isRemap;
    return matched ? collectEvidence(item, keywords, isRemap) : null;
}

function unsuppressedEvidence(
    item: RawItem,
    keywords: Set<string>,
    comments: Record<string, string>,
    policy: z.infer<typeof config>,
) {
    const evidenceLines = evaluateItem(item, keywords);
    if (!evidenceLines) return;
    const lines = [item.statementLine - 1, item.line - 1, item.line];
    for (const line of evidenceLines) lines.push(line - 1, line);
    const prefix = policy.suppression_prefix;
    for (const line of lines) {
        const comment = comments[String(line)];
        if (!comment) continue;
        const body = stripComment(comment);
        if (!body.startsWith(prefix)) continue;
        if (body.slice(prefix.length).trim().length >= policy.min_reason_length) return;
        evidenceLines.push(line);
    }
    return evidenceLines;
}

function buildDiagnostic(item: RawItem, evidenceLines: number[], suppressionPrefix: string): Diagnostic {
    const reason = item.rule === "CPL001" ? "Speculative compatibility default" : "Compatibility branch";
    const marker = item.path.endsWith(".py") ? "#" : "//";
    return {
        rule: item.rule,
        path: item.path,
        line: item.line,
        endLine: item.endLine,
        evidenceLines,
        column: item.column,
        message: reason + ". Use one code path or explain why both are needed with " +
            marker + " " + suppressionPrefix + " <reason>.",
        severity: "error",
    };
}

export async function canonical(input: Input, root: string, configFile?: string) {
    const file = configFile ?? join(root, "canonical-path-lint.json");
    const policy = configFile || existsSync(file) ? readConfig(file, config) : config.parse({});
    const keywords = new Set(policy.compat_keywords.map((word) => word.toLowerCase()));
    const files = input.paths.filter((path) => included(path, policy));
    const python = files.filter((path) => path.endsWith(".py"));
    const extracted: RawFile[] = python.length
        ? await analyze(input, "uv", [
            "run",
            "--offline",
            "--no-project",
            "python",
            "-I",
            join(import.meta.dirname, "canonical_path.py"),
            ...python,
        ], z.array(rawFile))
        : [];
    for (const path of files) {
        if (!path.endsWith(".py")) extracted.push(typescriptFile(input.dir, path));
    }

    const diagnostics = new Map<string, Diagnostic>();
    for (const { comments, items } of extracted) {
        for (const item of items) {
            const evidence = unsuppressedEvidence(item, keywords, comments, policy);
            if (!evidence) continue;
            const key = item.path + ":" + item.line + ":" + item.rule;
            diagnostics.set(key, buildDiagnostic(item, evidence, policy.suppression_prefix));
        }
    }
    const sorted = [...diagnostics.values()].sort((a, b) =>
        a.path.localeCompare(b.path) || a.line - b.line || a.rule.localeCompare(b.rule)
    );
    const covers = (from: string, to: string) =>
        (to.endsWith(".py") ? from.endsWith(".py") : typescript.has(extname(from))) && included(from, policy);
    return { diagnostics: sorted, covers };
}

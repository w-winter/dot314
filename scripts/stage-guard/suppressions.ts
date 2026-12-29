import { readFileSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { forEachComment } from "ts-api-utils";
import ts from "typescript";
import { z } from "zod";
import { analyze, type Diagnostic, type Input } from "./analyzer.ts";
import { javascript, shell, typescript } from "./scope.ts";

const MIN_REASON_LENGTH = 12;

const pythonComment = z.object({ path: z.string(), line: z.int().positive(), text: z.string() });
const astComment = z.object({
    file: z.string(),
    text: z.string(),
    range: z.object({
        start: z.object({ line: z.int().nonnegative() }),
        end: z.object({ line: z.int().nonnegative() }),
    }),
});

interface CommentEntry {
    path: string;
    startLine: number;
    endLine: number;
    text: string;
}

interface DirectiveSpec {
    rule: (match: RegExpExecArray) => string;
    detect: RegExp;
    raw?: boolean;
    isValid: (match: RegExpExecArray, previous: string | undefined) => boolean;
    message: (match: RegExpExecArray) => string;
}

export function stripComment(text: string): string {
    if (text.startsWith("//")) return text.replace(/^\/\/+/, "").trim();
    if (text.startsWith("#")) return text.replace(/^#+/, "").trim();
    if (text.startsWith("/*")) return text.slice(2, text.endsWith("*/") ? -2 : undefined).trim();
    return text.trim();
}

function scanJsComments(dir: string, path: string): CommentEntry[] {
    const content = readFileSync(join(dir, path), "utf8");
    // Comment traversal needs parent links to distinguish comparisons from JSX delimiters.
    const source = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true);
    const comments: CommentEntry[] = [];
    forEachComment(source, (fullText, range) => {
        comments.push({
            path,
            startLine: source.getLineAndCharacterOfPosition(range.pos).line + 1,
            endLine: source.getLineAndCharacterOfPosition(Math.max(range.pos, range.end - 1)).line + 1,
            text: fullText.slice(range.pos, range.end),
        });
    });
    return comments;
}

function specificName(codes: string): boolean {
    const trimmed = codes.trim();
    return trimmed.length > 0 && trimmed.toLowerCase() !== "all";
}

function splitReason(rest: string, separator: string) {
    const sep = rest.indexOf(separator);
    return {
        codes: (sep >= 0 ? rest.slice(0, sep) : rest).trim(),
        reason: sep >= 0 ? rest.slice(sep + separator.length).trim() : "",
    };
}

function hasExplanation(inline: string, previous: string | undefined, notReason: RegExp): boolean {
    if (inline.length >= MIN_REASON_LENGTH) return true;
    if (!previous || !/^(?:#(?![!])|\/[/*])/u.test(previous)) return false;
    const body = stripComment(previous);
    return !notReason.test(body) && body.length >= MIN_REASON_LENGTH;
}

function unexplained(entries: CommentEntry[], specs: DirectiveSpec[]): Diagnostic[] {
    const byEnd = new Map<number, CommentEntry>();
    for (const item of entries) byEnd.set(item.endLine, item);
    const diagnostics: Diagnostic[] = [];
    for (const item of entries) {
        const body = stripComment(item.text);
        for (const spec of specs) {
            const match = spec.detect.exec(spec.raw ? item.text : body);
            if (!match || spec.isValid(match, byEnd.get(item.startLine - 1)?.text)) continue;
            diagnostics.push({
                path: item.path,
                line: item.startLine,
                endLine: item.endLine,
                previousReason: (line) => spec.isValid(match, line),
                severity: "error",
                rule: spec.rule(match),
                message: spec.message(match),
            });
        }
    }
    return diagnostics;
}

const JS_DISABLE_SPECS: DirectiveSpec[] = [
    {
        rule: (m) => "suppression(" + m[1] + "-disable)",
        detect: /^(eslint|oxlint)-disable(?:-(?:next-)?line)?(?=$|\s)([\s\S]*)$/u,
        isValid: (m) => {
            const { codes, reason } = splitReason(m[2].trim(), "--");
            return specificName(codes) && reason.length >= MIN_REASON_LENGTH;
        },
        message: (m) =>
            m[1] + "-disable requires specific rule name(s) and -- <reason> of at least " +
            MIN_REASON_LENGTH + " characters.",
    },
];

const TS_SPECS: DirectiveSpec[] = [
    ...JS_DISABLE_SPECS,
    {
        rule: () => "suppression(SAFETY)",
        detect: /^SAFETY\s*:([\s\S]*)$/u,
        isValid: (m) => m[1].trim().length >= MIN_REASON_LENGTH,
        message: () => "SAFETY: requires at least " + MIN_REASON_LENGTH + " characters explaining the invariant.",
    },
];

const JS_SPECS: DirectiveSpec[] = [
    ...JS_DISABLE_SPECS,
    {
        rule: () => "suppression(ts-comment)",
        detect: /^@ts-(ignore|nocheck\b)/u,
        isValid: () => false,
        message: (m) => "Do not use @ts-" + m[1] + "; use @ts-expect-error with a 12-character explanation instead.",
    },
    {
        rule: () => "suppression(ts-comment)",
        detect: /^@ts-expect-error([\s\S]*)$/u,
        isValid: (m) => m[1].replace(/^[\s:;-]+/u, "").trim().length >= MIN_REASON_LENGTH,
        message: () => "@ts-expect-error requires an explanation of at least " + MIN_REASON_LENGTH + " characters.",
    },
];

const PYTHON_SPECS: DirectiveSpec[] = [
    {
        rule: () => "suppression(noqa)",
        raw: true,
        detect: /(?:^|#)\s*(?:(?:ruff|flake8)\s*:\s*)?noqa(?=$|[\s:#-])([\s\S]*)$/iu,
        isValid: (m) => {
            const parsed = /^\s*:\s*([A-Za-z0-9_]+(?:\s*,\s*[A-Za-z0-9_]+)*)\s*(?:--|#)\s*([\s\S]+)$/u.exec(m[1]);
            return parsed !== null && specificName(parsed[1]) && parsed[2].trim().length >= MIN_REASON_LENGTH;
        },
        message: () =>
            "# noqa requires specific rule code(s) and -- <reason> (or # <reason>) of at least " +
            MIN_REASON_LENGTH + " characters.",
    },
    {
        rule: () => "suppression(type-ignore)",
        raw: true,
        detect: /(?:^|#)\s*type\s*:\s*ignore(?=$|[\s\[#:-])([\s\S]*)$/iu,
        isValid: (m) => {
            const parsed = /^\s*\[([^\]]+)\]\s*(?:--|#)\s*([\s\S]+)$/u.exec(m[1]);
            return parsed !== null && specificName(parsed[1]) && parsed[2].trim().length >= MIN_REASON_LENGTH;
        },
        message: () =>
            "# type: ignore requires specific code(s) in [...] and -- <reason> (or # <reason>) of at least " +
            MIN_REASON_LENGTH + " characters.",
    },
];

const SHELL_SPECS: DirectiveSpec[] = [
    {
        rule: () => "suppression(shellcheck-disable)",
        detect: /^shellcheck\b(?=[\s\S]*\bdisable=)([\s\S]*)$/iu,
        isValid: (m, previous) => {
            const hash = m[1].indexOf("#");
            const directive = hash >= 0 ? m[1].slice(0, hash) : m[1];
            const inline = hash >= 0 ? m[1].slice(hash + 1).trim() : "";
            const codes = /\bdisable=([^\s#]+)/iu.exec(directive)?.[1] ?? "";
            return specificName(codes) && /SC\d+/i.test(codes) && hasExplanation(inline, previous, /^shellcheck\b/iu);
        },
        message: () =>
            "shellcheck disable requires specific SC code(s) and # <reason> (or a preceding comment) of at least " +
            MIN_REASON_LENGTH + " characters.",
    },
];

const SWIFT_SPECS: DirectiveSpec[] = [
    {
        rule: () => "suppression(swiftlint-disable)",
        detect: /^swiftlint:disable(?::(?:next|previous|this))?(?=$|\s)([\s\S]*)$/u,
        isValid: (m, previous) => {
            const { codes, reason } = splitReason(m[1].trim(), " - ");
            return specificName(codes) && hasExplanation(reason, previous, /^swiftlint:/u);
        },
        message: () =>
            "swiftlint:disable requires specific rule name(s) and - <reason> (or a preceding comment) of at least " +
            MIN_REASON_LENGTH + " characters.",
    },
];

const GO_SPECS: DirectiveSpec[] = [
    {
        rule: () => "suppression(nolint)",
        detect: /^nolint(?=$|[\s:/])([\s\S]*)$/u,
        isValid: (m) => {
            const parsed = /^:([^\s/]+)\s*\/\/\s*([\s\S]+)$/u.exec(m[1]);
            return parsed !== null && specificName(parsed[1]) && parsed[2].trim().length >= MIN_REASON_LENGTH;
        },
        message: () =>
            "//nolint requires specific linter name(s) and // <reason> of at least " +
            MIN_REASON_LENGTH + " characters.",
    },
];

const RUST_SPECS: DirectiveSpec[] = [
    {
        rule: () => "suppression(ast-grep-ignore)",
        detect: /^ast-grep-ignore(?=$|[\s:])([\s\S]*)$/u,
        isValid: (m, previous) => {
            const codes = /^\s*:\s*(\S+)/u.exec(m[1])?.[1] ?? "";
            return specificName(codes) && hasExplanation("", previous, /^ast-grep-ignore\b/u);
        },
        message: () =>
            "ast-grep-ignore requires a specific rule ID and a preceding comment of at least " +
            MIN_REASON_LENGTH + " characters explaining why the exception is needed.",
    },
];

const AST_GREP_LANGUAGES = [
    { match: (path: string) => shell.has(extname(path)), language: "bash", kinds: ["comment"], specs: SHELL_SPECS },
    { match: (path: string) => extname(path) === ".swift", language: "swift", kinds: ["comment", "multiline_comment"], specs: SWIFT_SPECS },
    { match: (path: string) => extname(path) === ".go", language: "go", kinds: ["comment"], specs: GO_SPECS },
    { match: (path: string) => extname(path) === ".rs", language: "rust", kinds: ["line_comment", "block_comment"], specs: RUST_SPECS },
];

async function astGrepComments(input: Input, language: string, kinds: string[], paths: string[]) {
    const rule = [
        "id: comments",
        "language: " + language,
        "rule:",
        kinds.length === 1
            ? "  kind: " + kinds[0]
            : "  any:\n" + kinds.map((kind) => "    - kind: " + kind).join("\n"),
    ].join("\n");
    const matches = await analyze(
        input,
        "ast-grep",
        ["scan", "--inline-rules", rule, "--json=compact", ...paths.map((path) => join(input.dir, path))],
        z.array(astComment),
        [0, 1],
    );
    const byFile = new Map<string, CommentEntry[]>();
    for (const match of matches) {
        const path = relative(input.dir, resolve(input.dir, match.file));
        const list = byFile.get(path) ?? [];
        list.push({
            path,
            startLine: match.range.start.line + 1,
            endLine: match.range.end.line + 1,
            text: match.text,
        });
        byFile.set(path, list);
    }
    return byFile;
}

async function checkPythonFiles(input: Input, paths: string[]) {
    if (!paths.length) return [];
    const raw = await analyze(
        input,
        "uv",
        ["run", "--offline", "--no-project", "python", "-I", join(import.meta.dirname, "python_comments.py"), ...paths],
        z.array(pythonComment),
    );
    const entries = raw.map((item) => ({ path: item.path, startLine: item.line, endLine: item.line, text: item.text }));
    return unexplained(entries, PYTHON_SPECS);
}

export async function suppressions(input: Input): Promise<Diagnostic[]> {
    const diagnostics: Diagnostic[] = [];
    for (const path of input.paths.filter((file) => javascript.has(extname(file)))) {
        const specs = typescript.has(extname(path)) ? TS_SPECS : JS_SPECS;
        diagnostics.push(...unexplained(scanJsComments(input.dir, path), specs));
    }
    diagnostics.push(...await checkPythonFiles(input, input.paths.filter((file) => extname(file) === ".py")));
    for (const spec of AST_GREP_LANGUAGES) {
        const paths = input.paths.filter(spec.match);
        if (!paths.length) continue;
        const byFile = await astGrepComments(input, spec.language, spec.kinds, paths);
        for (const entries of byFile.values()) diagnostics.push(...unexplained(entries, spec.specs));
    }
    return diagnostics;
}

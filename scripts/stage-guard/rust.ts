import { readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { z } from "zod";
import { analyze, type Diagnostic, type Input } from "./analyzer.ts";

const MIN_REASON_LENGTH = 12;
const NON_PROD_RUST = /(?:^|\/)(?:tests?\.rs$|(?:tests?|benches|examples)\/)|_test\.rs$/;

export function rustCovers(path: string, _to: string, rule: string) {
    return path.endsWith(".rs") && (rule !== "rust-unwrap-prod" || !NON_PROD_RUST.test(path));
}

const astGrepMatch = z.object({
    ruleId: z.string(),
    file: z.string(),
    text: z.string(),
    message: z.string(),
    range: z.object({
        byteOffset: z.object({ start: z.int().nonnegative(), end: z.int().nonnegative() }),
        start: z.object({ line: z.int().nonnegative(), column: z.int().nonnegative() }),
        end: z.object({ line: z.int().nonnegative(), column: z.int().nonnegative() }),
    }),
});
type Match = z.infer<typeof astGrepMatch>;

interface CommentNode {
    startLine: number;
    endLine: number;
    startCol: number;
    startByte: number;
    endByte: number;
    text: string;
}

function commentBody(text: string): string {
    if (text.startsWith("//")) return text.replace(/^\/\/+/, "").trim();
    if (text.startsWith("/*")) return text.slice(2, text.endsWith("*/") ? -2 : undefined).trim();
    return text.trim();
}

function isStandaloneLine(lines: string[], comment: CommentNode): boolean {
    const lineText = lines[comment.startLine - 1] ?? "";
    return lineText.slice(0, comment.startCol).trim().length === 0;
}

function contiguousCommentsBefore(comments: CommentNode[], lines: string[], startLine: number): CommentNode[] {
    const byEnd = new Map<number, CommentNode[]>();
    for (const item of comments) {
        if (item.endLine < startLine && !isStandaloneLine(lines, item)) continue;
        const list = byEnd.get(item.endLine) ?? [];
        list.push(item);
        byEnd.set(item.endLine, list);
    }
    const nearby: CommentNode[] = [...(byEnd.get(startLine) ?? [])];
    let cursor = startLine - 1;
    while (cursor >= 1 && byEnd.has(cursor)) {
        const chunk = byEnd.get(cursor) ?? [];
        nearby.push(...chunk);
        cursor = Math.min(...chunk.map((item) => item.startLine)) - 1;
    }
    return nearby.sort((a, b) => a.startLine - b.startLine || a.startCol - b.startCol);
}

function inspectSafetyComments(ordered: CommentNode[]) {
    const safetyLines = new Set<number>();
    let valid = false;
    for (let i = 0; i < ordered.length; i++) {
        const match = /^SAFETY\s*:([\s\S]*)/u.exec(commentBody(ordered[i].text));
        if (!match) continue;
        let combined = match[1].trim();
        for (let line = ordered[i].startLine; line <= ordered[i].endLine; line++) safetyLines.add(line);
        for (let j = i + 1; j < ordered.length; j++) {
            const next = commentBody(ordered[j].text);
            if (/\b(?:SAFETY|ast-grep-ignore)\b/u.test(next)) break;
            combined = (combined + " " + next).trim();
            for (let line = ordered[j].startLine; line <= ordered[j].endLine; line++) safetyLines.add(line);
        }
        if (combined.length >= MIN_REASON_LENGTH) valid = true;
    }
    return { valid, safetyLines: [...safetyLines] };
}

function stripCommentsFromMatch(match: Match, comments: CommentNode[]): string {
    const { start, end } = match.range.byteOffset;
    const inside = comments
        .filter((item) => item.startByte >= start && item.endByte <= end)
        .sort((a, b) => a.startByte - b.startByte);
    if (!inside.length) return match.text;
    const bytes = Buffer.from(match.text, "utf8");
    const kept: Buffer[] = [];
    let cursor = 0;
    for (const comment of inside) {
        const relStart = comment.startByte - start;
        const relEnd = comment.endByte - start;
        if (relStart > cursor) kept.push(bytes.subarray(cursor, relStart));
        kept.push(Buffer.from(" "));
        cursor = Math.max(cursor, relEnd);
    }
    if (cursor < bytes.length) kept.push(bytes.subarray(cursor));
    return Buffer.concat(kept).toString("utf8");
}

function extractRustReason(attributeText: string): string | null {
    const rawMatch = /\breason\s*=\s*r(#*)"([\s\S]*?)"\1/u.exec(attributeText);
    if (rawMatch) return rawMatch[2].trim();
    const quotedMatch = /\breason\s*=\s*"((?:\\.|[^"\\])*)"/u.exec(attributeText);
    if (quotedMatch) return quotedMatch[1].replace(/\\./g, " ").trim();
    return null;
}

function checkAttribute(path: string, match: Match, comments: CommentNode[]): Diagnostic | null {
    const cleaned = stripCommentsFromMatch(match, comments);
    const header = /^#!?\[\s*(allow|expect)\s*\(/u.exec(cleaned);
    if (!header) return null;
    const reason = extractRustReason(cleaned);
    if (reason !== null && reason.length >= MIN_REASON_LENGTH) return null;
    return {
        path,
        line: match.range.start.line + 1,
        endLine: match.range.end.line + 1,
        severity: "error",
        rule: "rust-unexplained-attribute",
        message: "Rust #[" + header[1] + '(...)] requires reason = "<explanation>" of at least ' +
            MIN_REASON_LENGTH + " characters.",
    };
}

function checkUnsafeBlocks(
    dir: string,
    unsafeBlocks: { path: string; line: number; endLine: number }[],
    commentsByFile: Map<string, CommentNode[]>,
) {
    const linesByFile = new Map<string, string[]>();
    const diagnostics: Diagnostic[] = [];
    for (const block of unsafeBlocks) {
        let lines = linesByFile.get(block.path);
        if (!lines) {
            lines = readFileSync(join(dir, block.path), "utf8").split("\n");
            linesByFile.set(block.path, lines);
        }
        const nearby = contiguousCommentsBefore(commentsByFile.get(block.path) ?? [], lines, block.line);
        const { valid, safetyLines } = inspectSafetyComments(nearby);
        if (valid) continue;
        diagnostics.push({
            path: block.path,
            line: block.line,
            endLine: block.endLine,
            evidenceLines: safetyLines.length ? safetyLines : undefined,
            previousReason: (line) => /^\/[/*]\s*SAFETY\s*:/u.test(line),
            severity: "error",
            rule: "rust-undocumented-unsafe",
            message: "Undocumented unsafe block. Add a preceding // SAFETY: comment of at least " +
                MIN_REASON_LENGTH + " characters stating the upheld invariant.",
        });
    }
    return diagnostics;
}

export async function rustLint(input: Input): Promise<Diagnostic[]> {
    const absolutePaths = input.paths.map((path) => join(input.dir, path));
    const matches = await analyze(
        input,
        "ast-grep",
        ["scan", "--rule", join(import.meta.dirname, "rust-rules.yml"), "--json=compact", ...absolutePaths],
        z.array(astGrepMatch),
        [0, 1],
    );

    const commentsByFile = new Map<string, CommentNode[]>();
    const unsafeBlocks: { path: string; line: number; endLine: number }[] = [];
    const attributes: { path: string; match: Match }[] = [];
    const diagnostics: Diagnostic[] = [];

    for (const match of matches) {
        const path = relative(input.dir, resolve(input.dir, match.file));
        const startLine = match.range.start.line + 1;
        const endLine = match.range.end.line + 1;
        if (match.ruleId === "internal-comment") {
            const list = commentsByFile.get(path) ?? [];
            list.push({
                startLine,
                endLine,
                startCol: match.range.start.column,
                startByte: match.range.byteOffset.start,
                endByte: match.range.byteOffset.end,
                text: match.text,
            });
            commentsByFile.set(path, list);
        } else if (match.ruleId === "rust-undocumented-unsafe") {
            unsafeBlocks.push({ path, line: startLine, endLine });
        } else if (match.ruleId === "rust-unexplained-attribute") {
            attributes.push({ path, match });
        } else if (rustCovers(path, path, match.ruleId)) {
            diagnostics.push({ path, line: startLine, endLine, severity: "error", rule: match.ruleId, message: match.message });
        }
    }

    for (const { path, match } of attributes) {
        const issue = checkAttribute(path, match, commentsByFile.get(path) ?? []);
        if (issue) diagnostics.push(issue);
    }
    diagnostics.push(...checkUnsafeBlocks(input.dir, unsafeBlocks, commentsByFile));
    return diagnostics;
}

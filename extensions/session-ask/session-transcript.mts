// Reads Pi session JSONL files and renders them as `[#N]`-indexed transcripts. Also imported by scripts/agy-session-ask.

import * as fs from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import * as readline from "node:readline";

export type RenderedEntry = {
    index: number;
    type: string;
    id?: string;
    timestamp?: string;
    lines: string[];
    /** Lower-cased rendered content for substring search */
    textForSearch: string;
};

function extractTextBlocks(content: any): string {
    if (!Array.isArray(content)) return "";
    return content
        .map((block) => (block?.type === "text" && typeof block.text === "string" ? block.text : ""))
        .filter(Boolean)
        .join("\n")
        .trim();
}

function truncateText(text: string, maxChars: number): string {
    const trimmed = text ?? "";
    if (trimmed.length <= maxChars) return trimmed;
    return trimmed.slice(0, maxChars) + `... (${trimmed.length - maxChars} more chars)`;
}

function formatToolCall(name: string, args: Record<string, any>): string {
    const keyParts: string[] = [];

    if (typeof args.path === "string") keyParts.push(args.path);
    else if (typeof args.file_path === "string") keyParts.push(args.file_path);

    const cmd = typeof args.command === "string" ? args.command : (typeof args.cmd === "string" ? args.cmd : undefined);
    if (cmd) {
        const preview = cmd.length > 100 ? cmd.slice(0, 100) + "..." : cmd;
        keyParts.push("`" + preview.replace(/\n/g, " ") + "`");
    }

    if (typeof args.oldText === "string" && typeof args.newText === "string") {
        const oldPreview = args.oldText.length > 60 ? args.oldText.slice(0, 60) + "..." : args.oldText;
        const newPreview = args.newText.length > 60 ? args.newText.slice(0, 60) + "..." : args.newText;
        keyParts.push(`"${oldPreview.replace(/\n/g, "\\n")}" → "${newPreview.replace(/\n/g, "\\n")}"`);
    }

    if (typeof args.search === "string" && typeof args.replace === "string") {
        const oldPreview = args.search.length > 60 ? args.search.slice(0, 60) + "..." : args.search;
        const newPreview = args.replace.length > 60 ? args.replace.slice(0, 60) + "..." : args.replace;
        keyParts.push(`"${oldPreview.replace(/\n/g, "\\n")}" → "${newPreview.replace(/\n/g, "\\n")}"`);
    }

    if (typeof args.pattern === "string") keyParts.push(`pattern="${args.pattern}"`);
    if (typeof args.query === "string") keyParts.push(`"${args.query}"`);

    if (typeof args.content === "string" && ["write", "file_actions", "create"].includes(name.toLowerCase())) {
        const contentPreview = args.content.length > 80 ? args.content.slice(0, 80) + "..." : args.content;
        keyParts.push(`content="${contentPreview.replace(/\n/g, "\\n")}"`);
    }

    return keyParts.length > 0 ? `[${name}] ${keyParts.join(" ")}` : `[${name}]`;
}

function formatToolResult(toolName: string, isError: boolean, content: string): string {
    const status = isError ? "✗" : "✓";
    const rendered = content && content.trim().length > 0 ? content.trim() : "(no content)";
    const truncated = truncateText(rendered, 800);
    const lines = truncated.split("\n");
    if (lines.length <= 1) return `TOOL [${toolName}]: ${status} ${truncated}`;
    return `TOOL [${toolName}]: ${status} ${lines[0]}\n` + lines.slice(1).map((l) => "  " + l).join("\n");
}

function formatCompactionEntry(entry: any): string[] {
    const tokensBefore = typeof entry.tokensBefore === "number" ? entry.tokensBefore.toLocaleString() : "?";
    const summary = typeof entry.summary === "string" ? entry.summary.trim() : "";
    const lines: string[] = [];
    lines.push("[compaction]");
    lines.push(`Compacted from ${tokensBefore} tokens`);
    if (summary) {
        lines.push("");
        lines.push(summary);
    }
    return lines;
}

function formatBranchSummaryEntry(entry: any): string[] {
    const fromId = typeof entry.fromId === "string" ? entry.fromId : "";
    const summary = typeof entry.summary === "string" ? entry.summary.trim() : "";
    const lines: string[] = [];
    lines.push("[branch_summary]");
    if (fromId) lines.push(`From: ${fromId}`);
    if (summary) {
        lines.push("");
        lines.push(summary);
    }
    return lines;
}

export async function loadSessionAsRenderedEntries(sessionPath: string): Promise<RenderedEntry[]> {
    const entries: RenderedEntry[] = [];

    const stream = fs.createReadStream(sessionPath, { encoding: "utf8" });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

    let index = 0;
    for await (const line of rl) {
        const trimmed = line.trim();
        if (!trimmed) continue;

        let record: any;
        try {
            record = JSON.parse(trimmed);
        } catch {
            continue;
        }

        index += 1;

        const entryType = typeof record?.type === "string" ? record.type : "unknown";
        const timestamp = typeof record?.timestamp === "string" ? record.timestamp : undefined;
        const id = typeof record?.id === "string" ? record.id : undefined;

        const linesOut: string[] = [];

        if (entryType === "message") {
            const msg = record?.message ?? {};
            const role = msg?.role;

            if (role === "user") {
                const text = extractTextBlocks(msg?.content);
                if (text) {
                    const split = text.split("\n");
                    linesOut.push(`USER: ${split[0]}`);
                    linesOut.push(...split.slice(1));
                }
            } else if (role === "assistant") {
                const content = Array.isArray(msg?.content) ? msg.content : [];
                const textBlocks: string[] = content
                    .filter((b: any) => b?.type === "text" && typeof b.text === "string" && b.text.trim().length > 0)
                    .map((b: any) => String(b.text).trim());

                const toolCalls: string[] = content
                    .filter((b: any) => b?.type === "toolCall")
                    .map((b: any) => {
                        const name = typeof b?.name === "string" ? b.name : "tool";

                        const rawArgs = b?.arguments;
                        let args: Record<string, any> = {};
                        if (rawArgs && typeof rawArgs === "object") {
                            args = rawArgs as Record<string, any>;
                        } else if (typeof rawArgs === "string") {
                            try {
                                const parsed = JSON.parse(rawArgs);
                                if (parsed && typeof parsed === "object") {
                                    args = parsed as Record<string, any>;
                                }
                            } catch {
                                // ignore
                            }
                        }

                        return formatToolCall(name, args);
                    });

                if (textBlocks.length > 0 || toolCalls.length > 0) {
                    const text = textBlocks.join("\n");
                    if (text) {
                        const split = text.split("\n");
                        linesOut.push(`ASSISTANT: ${split[0]}`);
                        linesOut.push(...split.slice(1).map((l) => `   ${l}`));
                    } else {
                        linesOut.push("ASSISTANT:");
                    }

                    if (toolCalls.length > 0) {
                        linesOut.push(...toolCalls.map((t) => `  ${t}`));
                    }
                }
            } else if (role === "toolResult") {
                const toolName = msg?.toolName ?? msg?.tool_name ?? "tool";
                const isError = Boolean(msg?.isError ?? msg?.is_error ?? false);
                const contentText = extractTextBlocks(msg?.content);
                linesOut.push(formatToolResult(String(toolName), isError, contentText));
            }
        } else if (entryType === "compaction") {
            linesOut.push(...formatCompactionEntry(record));
        } else if (entryType === "branch_summary") {
            linesOut.push(...formatBranchSummaryEntry(record));
        } else if (entryType === "model_change") {
            const provider = typeof record?.provider === "string" ? record.provider : "?";
            const modelId = typeof record?.modelId === "string" ? record.modelId : "?";
            linesOut.push(`[model_change] ${provider}/${modelId}`);
        } else if (entryType === "thinking_level_change") {
            const level = typeof record?.thinkingLevel === "string" ? record.thinkingLevel : "?";
            linesOut.push(`[thinking_level_change] ${level}`);
        } else if (entryType === "custom") {
            const customType = typeof record?.customType === "string" ? record.customType : "custom";
            linesOut.push(`[custom:${customType}]`);
        }

        if (linesOut.length === 0) {
            continue;
        }

        const headerParts = [`[#${index}]`];
        if (timestamp) headerParts.push(timestamp);
        headerParts.push(entryType);

        const header = headerParts.join(" ");

        const finalLines = [header, ...linesOut, ""]; // blank line between entries
        const textForSearch = finalLines.join("\n").toLowerCase();

        entries.push({
            index,
            type: entryType,
            id,
            timestamp,
            lines: finalLines,
            textForSearch,
        });
    }

    return entries;
}

export function expandHomePath(inputPath: string): string {
    const trimmed = (inputPath ?? "").trim();
    if (trimmed === "~") return homedir();
    if (trimmed.startsWith("~/")) return path.join(homedir(), trimmed.slice(2));
    return trimmed;
}

type SessionHeader = {
    type: "session";
    id: string;
    timestamp: string;
    cwd: string;
    parentSession?: string;
};

export function readSessionHeaderFromJsonl(sessionPath: string): SessionHeader | null {
    const resolved = expandHomePath(sessionPath);

    try {
        const fd = fs.openSync(resolved, "r");
        try {
            const buffer = Buffer.alloc(4096);
            const bytes = fs.readSync(fd, buffer, 0, buffer.length, 0);
            if (bytes <= 0) return null;
            const chunk = buffer.slice(0, bytes).toString("utf8");
            const firstLine = chunk.split("\n")[0]?.trim();
            if (!firstLine) return null;
            const parsed = JSON.parse(firstLine);
            if (!parsed || typeof parsed !== "object") return null;
            if (parsed.type !== "session") return null;
            return parsed as SessionHeader;
        } finally {
            fs.closeSync(fd);
        }
    } catch {
        return null;
    }
}

export function getParentSessionChain(sessionPath: string, maxDepth: number): string[] {
    const parents: string[] = [];
    let currentPath = expandHomePath(sessionPath);

    for (let i = 0; i < maxDepth; i += 1) {
        const header = readSessionHeaderFromJsonl(currentPath);
        const parent = header?.parentSession;
        if (!parent) break;

        const resolvedParent = expandHomePath(parent);
        parents.push(resolvedParent);
        currentPath = resolvedParent;
    }

    return parents;
}

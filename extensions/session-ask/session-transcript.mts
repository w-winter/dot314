// Pi and scripts/agy-session-ask share entry labels. The session header occupies position 1.
import * as fs from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import * as path from "node:path";
import type { ToolCall } from "@earendil-works/pi-ai";
import {
    getLatestCompactionEntry, parseSessionEntries, SessionManager, sessionEntryToContextMessages,
    type ContextEditEntry, type ExtensionContext, type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";

import { readGroundedRetentionRecord } from "../_shared/grounded-compaction-record.ts";

export const scopes = ["branch", "compacted", "all"] as const;
export type Scope = typeof scopes[number];
type Manager = ExtensionContext["sessionManager"];
export type TranscriptSelection = { scope?: Scope; leafId?: string; atEntryId?: string };

export const roles = [
    "user", "assistant", "toolResult", "custom", "bashExecution", "compaction", "branch_summary",
    "model_change", "thinking_level_change",
] as const;
type Role = typeof roles[number];

export type RenderedEntry = {
    index: number;
    id: string;
    type: SessionEntry["type"];
    timestamp: string;
    leafId: string;
    compacted: boolean;
    role: Role;
    /** Model ID recorded on an assistant reply, without its provider. */
    model?: string;
    tools: string[];
    label?: string;
    /** Visible assistant text blocks only (omitting tool calls), set when the message also made tool calls. */
    prose?: string;
    header: string;
    text: string;
    /** Original text segments only. A citation cannot match a generated label or span separate blocks. */
    quotes: string[];
};

const Header = Type.Object({
    type: Type.Literal("session"), id: Type.String({ minLength: 1 }), parentSession: Type.Optional(Type.String()),
});

/** Opening a file with SessionManager.open can rewrite it. Parse into a non-persisting manager instead. */
export async function savedSession(sessionPath: string, signal?: AbortSignal): Promise<SessionManager> {
    if (!sessionPath.endsWith(".jsonl")) throw new Error("Expected a Pi .jsonl session file");
    const text = await readFile(sessionPath, { encoding: "utf8", signal });
    const records = parseSessionEntries(text);
    const header = records[0];
    if (!Check(Header, header)) throw new Error("Not a readable Pi session file: " + sessionPath);
    // getBranch follows parent pointers without cycle detection. Pi always appends children after parents.
    const seen = new Set<string>();
    for (const row of records.slice(1)) {
        if (!row?.id || row.type === "session" || seen.has(row.id) || (row.parentId !== null && !seen.has(row.parentId))) {
            throw new Error("Invalid Pi entry ID or parent in " + sessionPath);
        }
        seen.add(row.id);
    }
    return SessionManager.inMemory(process.cwd(), undefined, records);
}

export async function resolveSession(current: Manager, requested?: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const active = current.getSessionFile();
    if (!requested) return { manager: current, sessionPath: active };
    const sessionPath = path.resolve(expandHomePath(requested));
    if (active && (sessionPath === path.resolve(active) || fs.realpathSync(sessionPath) === fs.realpathSync(active))) {
        return { manager: current, sessionPath: active };
    }
    return { manager: await savedSession(sessionPath, signal), sessionPath };
}

function toolText(call: ToolCall, quotes: string[]): string {
    const args = Object.entries(call.arguments).map(([name, value]) => {
        const text = typeof value === "string" ? value : JSON.stringify(value);
        quotes.push(text);
        return name + ": " + text;
    });
    return ["[" + call.name + " " + call.id + "]", ...args].join("\n");
}

type Body = Pick<RenderedEntry, "role" | "model" | "text" | "tools" | "quotes" | "label" | "prose">;

export function renderBody(source: SessionEntry, edit: ContextEditEntry | undefined, includeToolCalls = true): Body | undefined {
    if (edit?.replacement === null) return;
    const body = (role: Role, text: string, label?: string): Body =>
        ({ role, text, label, tools: [], quotes: [text] });
    switch (source.type) {
        case "compaction": {
            const record = readGroundedRetentionRecord(source);
            const summary = record ? record.summaryBody : source.summary;
            const result = body("compaction", summary, "firstKeptEntryId=" + source.firstKeptEntryId);
            if (record?.retainedEntryIds.length) {
                const refs = record.retainedEntryIds.map(id => id + ":" + (record.decisions[id]?.action ?? "verbatim"));
                result.text += "\n\nRetained user IDs at compaction (read originals by ID): " + refs.join(", ");
            }
            return result;
        }
        case "branch_summary":
            return body("branch_summary", source.summary, "fromId=" + source.fromId);
        case "model_change":
            return body("model_change", source.provider + "/" + source.modelId);
        case "thinking_level_change":
            return body("thinking_level_change", source.thinkingLevel);
    }

    const [message] = sessionEntryToContextMessages(source);
    if (!message) return;
    if (message.role === "bashExecution") {
        return { role: message.role, tools: ["bash"], text: message.command + "\n" + message.output, quotes: [message.command, message.output] };
    }
    if (message.role !== "user" && message.role !== "assistant" && message.role !== "toolResult" && message.role !== "custom") return;

    const model = message.role === "assistant" && message.model ? { model: message.model } : undefined;
    const content = edit ? edit.replacement.content : message.content;
    if (message.role === "assistant" && Array.isArray(content)) {
        const tools: string[] = [];
        const quotes: string[] = [];
        const parts: string[] = [];
        const prose: string[] = [];
        for (const block of content) {
            if (block.type === "text") {
                quotes.push(block.text);
                parts.push(block.text);
                prose.push(block.text);
            } else if (includeToolCalls && block.type === "toolCall") {
                tools.push(block.name);
                parts.push(toolText(block, quotes));
            }
        }
        if (parts.length) return { role: message.role, ...model, text: parts.join("\n"), tools, quotes, ...(tools.length && { prose: prose.join("\n") }) };
        return;
    }
    const quotes = Array.isArray(content) ? content.flatMap(block => block.type === "text" ? [block.text] : []) : [content];
    const text = quotes.join("\n");
    if (message.role === "toolResult") {
        const label = [message.toolName, message.toolCallId, message.isError ? "error" : "ok"].join(" ");
        return { role: message.role, text, label, tools: [message.toolName], quotes };
    }
    if (!text) return;
    return { role: message.role, ...model, text, tools: [], quotes, label: message.role === "custom" ? message.customType : undefined };
}

function selectedLeaves(current: string | null, entries: SessionEntry[], { scope = "branch", leafId, atEntryId }: TranscriptSelection) {
    if (atEntryId !== undefined) {
        if (leafId !== undefined || scope === "all") throw new Error("Cannot combine atEntryId with leafId or scope all");
        return [atEntryId];
    }
    const leaves = new Set<string>();
    if (current) leaves.add(current);
    if (scope === "all") {
        const parents = new Set(entries.map(entry => entry.parentId));
        for (const entry of entries) if (!parents.has(entry.id)) leaves.add(entry.id);
    }
    if (leafId === undefined) return leaves;
    if (!leaves.has(leafId)) throw new Error("Leaf is outside the selected scope: " + leafId);
    return [leafId];
}

/** Resolve edits and compaction only on the path through the requested entry, including that entry. */
export function selectedPath(manager: Manager, atEntryId: string | null, signal?: AbortSignal) {
    if (atEntryId !== null && !manager.getEntry(atEntryId)) throw new Error("Unknown atEntryId: " + atEntryId);
    const branch = atEntryId === null ? [] : manager.getBranch(atEntryId);
    const edits = new Map<string, ContextEditEntry>();
    for (const entry of branch) {
        signal?.throwIfAborted();
        if (entry.type === "context_edit") edits.set(entry.targetId, entry);
    }
    const checkpoint = getLatestCompactionEntry(branch);
    const cut = checkpoint ? branch.findIndex(entry => entry.id === checkpoint.firstKeptEntryId) : 0;
    return { branch, edits, checkpoint, cut };
}

/** Freeze the active tip and the append-only file boundary so even an all-branch cursor keeps the original leaves. */
export type Snapshot = { tip: string | null; end: string | null };

/** Select effective revisions on the requested paths. Shared revisions get one representative leaf, active first. */
export function renderTranscript(manager: Manager, selection: TranscriptSelection, options: {
    entryId?: string; onlyLeafId?: string; snapshot?: Snapshot; signal?: AbortSignal;
} = {}): RenderedEntry[] {
    const { entryId, snapshot, signal } = options;
    let entries = manager.getEntries();
    const tip = snapshot ? snapshot.tip : manager.getLeafId();
    if (snapshot && selection.scope === "all" && snapshot.end !== (entries.at(-1)?.id ?? null)) {
        const last = entries.findIndex(entry => entry.id === snapshot.end);
        if (last < 0) throw new Error("Missing session boundary for cursor");
        entries = entries.slice(0, last + 1);
    }
    const indices = new Map(entries.map((entry, i) => [entry.id, i + 2]));
    const rendered: RenderedEntry[] = [];
    const seen = new Set<string>();
    for (const leafId of selectedLeaves(tip, entries, selection)) {
        // Narrow within the caller's selection before shared revisions are deduplicated.
        if (options.onlyLeafId !== undefined && leafId !== options.onlyLeafId) continue;
        const { branch, cut, edits } = selectedPath(manager, leafId, signal);
        for (const [i, source] of branch.entries()) {
            signal?.throwIfAborted();
            if (entryId !== undefined && source.id !== entryId) continue;
            const compacted = i < cut;
            if (selection.scope === "compacted" && !compacted) continue;
            const edit = edits.get(source.id);
            const revision = edit?.id ?? source.id;
            if (seen.has(revision)) continue;
            const body = renderBody(source, edit);
            if (!body) continue;
            seen.add(revision);
            const index = indices.get(source.id);
            if (index === undefined) throw new Error("Missing session entry: " + source.id);
            const header = [
                "[#" + index + "]", source.timestamp, source.type, "entryId=" + source.id, "role=" + body.role,
                body.model && "model=" + body.model,
                selection.scope === "all" ? "leafId=" + leafId : "", compacted ? "compacted" : "", body.label,
            ].filter(Boolean).join(" ");
            rendered.push({
                index, id: source.id, type: source.type, timestamp: source.timestamp, leafId, compacted,
                ...body, header,
            });
        }
    }
    if (selection.scope === "all") rendered.sort((left, right) => left.index - right.index);
    return rendered;
}

export function formatEntry(entry: RenderedEntry): string {
    return entry.header + "\n" + entry.role.toUpperCase() + ": " + entry.text + "\n";
}

export function expandHomePath(inputPath: string): string {
    const trimmed = (inputPath ?? "").trim();
    if (trimmed === "~") return homedir();
    if (trimmed.startsWith("~/")) return path.join(homedir(), trimmed.slice(2));
    return trimmed;
}

export function readSessionHeaderFromJsonl(sessionPath: string): Static<typeof Header> | null {
    const resolved = expandHomePath(sessionPath);
    if (!resolved.endsWith(".jsonl")) return null;

    try {
        const fd = fs.openSync(resolved, "r");
        try {
            const buffer = Buffer.alloc(4096);
            const bytes = fs.readSync(fd, buffer, 0, buffer.length, 0);
            if (bytes <= 0) return null;
            const chunk = buffer.slice(0, bytes).toString("utf8");
            const firstLine = chunk.split("\n")[0]?.trim();
            if (!firstLine) return null;
            const parsed: unknown = JSON.parse(firstLine);
            return Check(Header, parsed) ? parsed : null;
        } finally {
            fs.closeSync(fd);
        }
    } catch {
        return null;
    }
}

export function getParentSessionChain(parentSession: string | undefined, maxDepth: number): string[] {
    const parents: string[] = [];
    let parent = parentSession;
    while (parent && parents.length < maxDepth) {
        const resolved = expandHomePath(parent);
        parents.push(resolved);
        if (parents.length === maxDepth) break;
        parent = readSessionHeaderFromJsonl(resolved)?.parentSession;
    }
    return parents;
}

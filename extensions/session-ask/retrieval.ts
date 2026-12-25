import { Type, type Static } from "typebox";

import { roles, scopes, type RenderedEntry } from "./session-transcript.mts";

export const scopeSchema = Type.Enum(scopes, {
    type: "string",
    description: "branch (default) includes retired history. compacted: only retired entries. all: other branches too, only on explicit request.",
});
export const sourceFields = {
    sessionPath: Type.Optional(Type.String({ description: "Pi JSONL file, e.g. a session_lineage parent. Default: current session." })),
    atEntryId: Type.Optional(Type.String({ minLength: 1, description: "Include history through this entry, for example the parent's delegation point." })),
};
export const selectionFields = {
    ...sourceFields,
    scope: Type.Optional(scopeSchema),
    leafId: Type.Optional(Type.String({ description: "With scope all, select a branch by leaf ID. Use atEntryId instead for historical reads." })),
};

export const DEFAULT_EXCERPT_CHARS = 4_000;
const readFields = {
    entryId: Type.String({ minLength: 1, description: "Exact Pi entry ID, not a [#N] label." }),
    offset: Type.Optional(Type.Integer({ minimum: 0, description: "Start at this character offset (default 0)." })),
    maxChars: Type.Optional(Type.Integer({ minimum: 2, description: "Excerpt length (default 4000), capped by toolResultMaxChars." })),
};
export const sessionReadParams = Type.Object({ ...selectionFields, ...readFields });

/** Offsets address the message body in JS string units, never the generated header. */
export function readEntry(entries: readonly RenderedEntry[], params: Static<typeof sessionReadParams>, maxChars: number) {
    const { entryId, offset = 0 } = params;
    const matches = entries.filter(entry => entry.id === entryId && (params.leafId === undefined || params.leafId === entry.leafId));
    if (!matches.length) throw new Error("No readable entry in the selected scope: " + entryId);
    if (matches.length > 1) {
        throw new Error("Multiple revisions of " + entryId + ". Specify leafId: " + matches.map(entry => entry.leafId).join(", "));
    }
    const [entry] = matches;
    if (offset > entry.text.length) throw new Error("Offset exceeds message length: " + entry.text.length);
    let end = Math.min(entry.text.length, offset + Math.min(maxChars, params.maxChars ?? DEFAULT_EXCERPT_CHARS));
    if (end < entry.text.length && /[\uD800-\uDBFF]/.test(entry.text[end - 1])) end--;
    const more = end < entry.text.length ? " nextOffset=" + end : "";
    return entry.header + " offset=" + offset + more + "\n" + entry.text.slice(offset, end);
}

export const analystReadTool = {
    name: "session_read",
    description: "Read a specific entry. Pass nextOffset as offset to continue a long message.",
    parameters: Type.Object({ ...readFields, leafId: selectionFields.leafId }, { additionalProperties: false }),
};

export const windowTool = {
    name: "session_window",
    description: "Read adjacent entries in chronological order starting at a [#N] index.",
    parameters: Type.Object({
        startIndex: Type.Integer({ minimum: 1 }),
        limit: Type.Integer({ minimum: 1 }),
    }, { additionalProperties: false }),
};

export const searchTool = {
    name: "session_search",
    description: "Newest matching entries first, with an excerpt around the first match. Repeat the same query with nextCursor as cursor for older results.",
    parameters: Type.Object({
        query: Type.String({ minLength: 1, description: "Substring or regex in the body, or an exact entry ID" }),
        mode: Type.Optional(Type.Enum(["substring", "regex"] as const, { type: "string" })),
        ignoreCase: Type.Optional(Type.Boolean({ description: "Default true" })),
        role: Type.Optional(Type.Enum(roles, { type: "string" })),
        tool: Type.Optional(Type.String({ description: "Exact tool name for a call or result" })),
        limit: Type.Optional(Type.Integer({ minimum: 1 })),
        cursor: Type.Optional(Type.Integer({ minimum: 0 })),
    }, { additionalProperties: false }),
};

// Match Pi grep's preview length, but center it on the hit rather than the beginning of a line.
const PREVIEW_CHARS = 500;

function matchPreview(entry: RenderedEntry, pattern: RegExp, query: string) {
    const hit = pattern.exec(entry.text);
    if (!hit && entry.id !== query) return;
    const index = hit?.index ?? 0;
    const padding = Math.max(0, Math.floor((PREVIEW_CHARS - (hit?.[0].length ?? 0)) / 2));
    const start = Math.max(0, Math.min(index - padding, entry.text.length - PREVIEW_CHARS));
    const excerpt = entry.text.slice(start, start + PREVIEW_CHARS);
    return entry.header + " offset=" + start + "\n" + excerpt;
}

export function searchEntries(
    entries: readonly RenderedEntry[], params: Static<typeof searchTool.parameters>,
    config: { maxSearchResults: number; toolResultMaxChars: number },
) {
    const { query, role, tool, cursor = 0 } = params;
    const limit = Math.min(config.maxSearchResults, params.limit ?? config.maxSearchResults);
    const source = params.mode === "regex" ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(source, params.ignoreCase === false ? "u" : "iu");
    const hits: string[] = [];
    let length = 0;
    for (let i = cursor; i < entries.length; i++) {
        const entry = entries[entries.length - 1 - i];
        if (role && entry.role !== role) continue;
        if (tool && !entry.tools.includes(tool)) continue;
        const match = matchPreview(entry, pattern, query);
        if (!match) continue;
        const more = "nextCursor=" + i + "\n";
        if (hits.length >= limit || (hits.length && length + match.length + more.length > config.toolResultMaxChars)) {
            return more + hits.join("\n\n");
        }
        hits.push(match);
        length += match.length + 2;
    }
    return hits.length ? hits.join("\n\n") : "No matching entries in the selected scope.";
}

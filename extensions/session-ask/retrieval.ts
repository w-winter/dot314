import { createHash } from "node:crypto";

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";

import { moveBeforeSplitSurrogate } from "../_shared/compaction-serialization.ts";
import { renderTranscript, roles, scopes, type RenderedEntry, type Snapshot, type TranscriptSelection } from "./session-transcript.mts";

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
export const DEFAULT_PAGE_CHARS = 12_000;
const PREVIEW_CHARS = 500;

const positive = Type.Integer({ minimum: 1 });
const id = Type.String({ minLength: 1 });
const direction = Type.Enum(["backward", "forward"] as const, {
    type: "string",
    description: "Scan direction: backward (default, newest first) or forward.",
});
const fields = {
    entryId: Type.Optional(Type.String({ minLength: 1, description: "Read only this ID (cannot combine with scan filters, limit, or cursor). Use offset to continue." })),
    offset: Type.Optional(Type.Integer({ minimum: 0, description: "Body offset from nextOffset, with entryId." })),
    fromEntryId: Type.Optional(Type.String({ minLength: 1, description: "Start a scan here (inclusive), before filtering." })),
    direction: Type.Optional(direction),
    roles: Type.Optional(Type.Array(Type.Enum(roles, { type: "string" }), { minItems: 1 })),
    tool: Type.Optional(Type.String({ minLength: 1, description: "Exact tool name on a call or result." })),
    includeToolCalls: Type.Optional(Type.Boolean({ description: "Default true. False omits assistant tool calls; for dialogue also set roles to user and assistant." })),
    query: Type.Optional(Type.String({ minLength: 1, description: "Literal, case-insensitive. Returns a preview around the first hit per entry." })),
    limit: Type.Optional(positive),
    maxChars: Type.Optional(Type.Integer({ minimum: 1, description: "Page budget in characters, including metadata (default 12000)." })),
    cursor: Type.Optional(Type.String({ description: "Pass nextCursor with the same selection and filters to continue a scan." })),
};
const strict = { additionalProperties: false };
export const entriesParameters = Type.Object({ ...selectionFields, ...fields }, strict);
export const querySchema = Type.Object({ ...fields, leafId: selectionFields.leafId }, strict);
type Query = Static<typeof querySchema>;

const nullableId = Type.Union([Type.String(), Type.Null()]);
const rowSchema = Type.Object({
    entryId: id, index: positive, role: Type.Enum(roles, { type: "string" }), timestamp: Type.String(),
    compacted: Type.Boolean(), leafId: Type.Optional(id), tools: Type.Optional(Type.Array(id)), label: Type.Optional(Type.String()),
    text: Type.String(), offset: Type.Integer({ minimum: 0 }), nextOffset: Type.Optional(positive),
});
export const entriesOutput = Type.Object({
    sessionId: id, atEntryId: nullableId, entries: Type.Array(rowSchema), nextCursor: Type.Optional(id),
});
type Row = Static<typeof rowSchema>;
type Page = Static<typeof entriesOutput>;
export type ReadLimits = { toolResultMaxChars: number; maxReadEntries: number; maxSearchResults: number };

export function requireSpace(limit: number, minimum: number) {
    if (minimum > limit) throw new Error("Page needs at least " + minimum + " characters. Increase maxChars.");
}

// Binary-search the largest length in [1, maximum] that satisfies fits; returns candidate(1) if even 1 does not fit.
export function fit<T>(maximum: number, candidate: (length: number) => T, fits: (value: T) => boolean): T {
    const full = candidate(maximum);
    if (fits(full)) return full;
    let low = 1;
    let high = maximum;
    while (high - low > 1) {
        const middle = Math.floor((low + high) / 2);
        if (fits(candidate(middle))) low = middle;
        else high = middle;
    }
    return candidate(low);
}

// A cursor identifies the search without copying the query or session path into it.
const cursorSchema = Type.Tuple([nullableId, nullableId, Type.Integer({ minimum: 0 }), id]);
function decodeCursor(cursor: string) {
    let value: unknown;
    try {
        value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    } catch (cause) {
        if (!(cause instanceof SyntaxError)) throw cause;
        throw new Error("Invalid entries cursor", { cause });
    }
    if (!Check(cursorSchema, value)) throw new Error("Invalid entries cursor");
    const [tip, end, position, key] = value;
    return { tip, end, position, key };
}

export function entryRequest(input: Query) {
    const { entryId, offset, fromEntryId, direction, roles, tool, query, limit, cursor, leafId } = input;
    if (entryId && (fromEntryId || direction || roles || tool || query || limit || cursor !== undefined)) {
        throw new Error("Use entryId for one entry or fromEntryId to scan with filters.");
    }
    if (!entryId && offset !== undefined) throw new Error("An offset requires entryId.");
    if (leafId !== undefined && !entryId && !fromEntryId) throw new Error("A revision leafId requires entryId or fromEntryId.");
    return { ...input, resume: cursor === undefined ? undefined : decodeCursor(cursor) };
}
type Request = ReturnType<typeof entryRequest>;

export type Transcript = {
    sessionId: string;
    snapshot: Snapshot;
    selection: TranscriptSelection;
    entriesFor: (leafId?: string) => RenderedEntry[];
};

function scanKey(sessionId: string, snapshot: Snapshot, selection: TranscriptSelection, request: Request) {
    const { scope = "branch", leafId } = selection;
    const { fromEntryId, direction = "backward", roles, tool, includeToolCalls = true, query, leafId: revisionLeaf } = request;
    const normalizedRoles = roles ? [...new Set(roles)].sort() : undefined;
    return createHash("sha256").update(JSON.stringify([
        sessionId, snapshot.tip, snapshot.end, scope, leafId, revisionLeaf,
        fromEntryId, direction, normalizedRoles, tool, includeToolCalls, query,
    ])).digest("base64url");
}

function resolveScanKey(sessionId: string, snapshot: Snapshot, selection: TranscriptSelection, request: Request) {
    const key = scanKey(sessionId, snapshot, selection, request);
    const { resume } = request;
    if (!resume) return key;
    const wrongEndpoint = selection.atEntryId !== undefined && (selection.scope === "all" || selection.atEntryId !== snapshot.tip);
    if (wrongEndpoint || resume.tip !== snapshot.tip || resume.end !== snapshot.end || key !== resume.key) {
        throw new Error("Cursor does not match the session or scan");
    }
    return key;
}

/** Freeze the selection now and render each requested branch only after checking its cursor. */
export function selectTranscript(
    manager: ExtensionContext["sessionManager"], selection: TranscriptSelection, signal?: AbortSignal, request?: Request,
): Transcript {
    const sessionId = manager.getSessionId();
    const snapshot = request?.resume
        ? { tip: request.resume.tip, end: request.resume.end }
        : {
            tip: selection.atEntryId ?? manager.getLeafId(),
            end: selection.scope === "all" ? manager.getEntries().at(-1)?.id ?? null : null,
        };
    const views = new Map<string | undefined, RenderedEntry[]>();
    function entriesFor(leafId = selection.leafId) {
        const cached = views.get(leafId);
        if (cached) return cached;
        const entries = renderTranscript(manager, selection, { snapshot, entryId: request?.entryId, onlyLeafId: leafId, signal });
        views.set(leafId, entries);
        return entries;
    }
    return { sessionId, snapshot, selection, entriesFor };
}

function startPosition(entries: RenderedEntry[], request: Request) {
    const { resume, entryId, fromEntryId, direction } = request;
    if (resume) {
        if (resume.position >= entries.length) throw new Error("Invalid entries cursor position");
        return resume.position;
    }
    const start = entryId ?? fromEntryId;
    if (!start) return direction === "forward" ? 0 : entries.length - 1;
    const matches = entries.filter(entry => entry.id === start);
    if (!matches.length) throw new Error("No readable entry in the selected scope: " + start);
    if (matches.length > 1) {
        throw new Error("Multiple revisions of " + start + ". Specify leafId: " + matches.map(entry => entry.leafId).join(", "));
    }
    return entries.indexOf(matches[0]);
}

function selectedText(entry: RenderedEntry, request: Request) {
    if (request.roles && !request.roles.includes(entry.role)) return;
    if (request.tool && !entry.tools.includes(request.tool)) return;
    if (request.includeToolCalls !== false || entry.role !== "assistant") return entry.text;
    const prose = entry.prose ?? entry.text;
    if (prose.trim()) return prose;
    if (request.entryId) throw new Error("No assistant text in " + entry.id);
}

type Match = { entry: RenderedEntry; text: string; position: number; hit: RegExpExecArray | undefined };

function* matchingRows(entries: RenderedEntry[], request: Request, signal?: AbortSignal): Generator<Match> {
    const { query } = request;
    const step = request.direction === "forward" ? 1 : -1;
    const pattern = query && new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
    for (let i = startPosition(entries, request); i >= 0 && i < entries.length; i += step) {
        signal?.throwIfAborted();
        const entry = entries[i];
        const text = selectedText(entry, request);
        if (text === undefined) continue;
        const hit = pattern ? pattern.exec(text) : undefined;
        if (hit === null) continue;
        yield { entry, text, position: i, hit };
        if (request.entryId) return;
    }
}

/** Search previews center on the first hit. Offsets always count UTF-16 units in the requested rendering. */
function excerpt({ entry, text, hit }: Match, all: boolean, offset: number, length: number): Row {
    if (hit) {
        const padding = Math.max(0, Math.floor((length - hit[0].length) / 2));
        offset = Math.max(0, Math.min(hit.index - padding, text.length - length));
        offset = moveBeforeSplitSurrogate(text, 0, offset);
    }
    const end = moveBeforeSplitSurrogate(text, offset, Math.min(text.length, offset + length));
    return {
        entryId: entry.id, index: entry.index, role: entry.role, timestamp: entry.timestamp, compacted: entry.compacted,
        ...(all && { leafId: entry.leafId }), ...(entry.tools.length && { tools: entry.tools }),
        ...(entry.label && { label: entry.label }),
        offset, text: text.slice(offset, end), ...(end < text.length && { nextOffset: end }),
    };
}

/** Count JSON escaping and metadata, not just the visible excerpt. Only shorten a row that cannot fit on a page by itself. */
function fitRow(match: Match, all: boolean, offset: number, room: number, first: boolean) {
    const { text, hit } = match;
    if (offset > text.length || moveBeforeSplitSurrogate(text, 0, offset) !== offset) {
        throw new Error("Invalid offset in " + match.entry.id);
    }
    const length = Math.min(text.length - offset, hit ? PREVIEW_CHARS : Infinity);
    const take = (chars: number) => excerpt(match, all, offset, chars);
    const fits = (row: Row) => JSON.stringify(row).length <= room;
    if (length <= room) {
        const full = take(length);
        if (fits(full)) return full;
    }
    if (!first) return;
    const row = fit(Math.min(length, Math.max(1, room)), take, fits);
    if (!row.text && text.length > offset) throw new Error("Increase maxChars to fit the first character.");
    return row;
}

/** A page lists each matching entry once. nextOffset continues an excerpt, nextCursor continues the scan. */
export function readEntryPage(transcript: Transcript, request: Request, limits: ReadLimits, signal?: AbortSignal): Page {
    signal?.throwIfAborted();
    const { sessionId, snapshot, selection } = transcript;
    const { tip, end } = snapshot;
    const { scope, atEntryId, leafId } = selection;
    const key = resolveScanKey(sessionId, snapshot, selection, request);
    const entries = transcript.entriesFor(request.leafId);
    const endpoint = atEntryId ?? leafId ?? request.leafId ?? (scope === "all" ? null : tip);
    const page: Page = { sessionId, atEntryId: endpoint, entries: [] };
    const maxChars = Math.min(request.maxChars ?? DEFAULT_PAGE_CHARS, limits.toolResultMaxChars);
    const cap = request.query ? limits.maxSearchResults : limits.maxReadEntries;
    const limit = Math.min(request.limit ?? cap, cap);
    const rows = matchingRows(entries, request, signal);
    let next = rows.next();
    let used = 0;
    while (!next.done) {
        const match = next.value;
        next = rows.next();
        const nextCursor = next.done ? undefined : Buffer.from(JSON.stringify([tip, end, next.value.position, key])).toString("base64url");
        const room = maxChars - JSON.stringify({ sessionId, atEntryId: endpoint, entries: [], nextCursor }).length - used;
        const row = fitRow(match, scope === "all", request.offset ?? 0, room, !page.entries.length);
        if (!row) break;
        page.entries.push(row);
        if (nextCursor) page.nextCursor = nextCursor;
        else delete page.nextCursor;
        used += JSON.stringify(row).length + 1;
        if (page.entries.length === limit) break;
    }
    requireSpace(maxChars, JSON.stringify(page).length);
    return page;
}

export function formatEntries(page: Page): string {
    let header = "sessionId=" + page.sessionId + " atEntryId=" + page.atEntryId;
    if (page.nextCursor) header += " nextCursor=" + page.nextCursor;
    const lines = page.entries.map(row => [
        "[#" + row.index + "]", row.timestamp, row.role, "entryId=" + row.entryId, row.leafId && "leafId=" + row.leafId,
        row.compacted && "compacted", row.label, "offset=" + row.offset, row.nextOffset && "nextOffset=" + row.nextOffset,
    ].filter(Boolean).join(" ") + "\n" + row.text);
    return [header, ...lines].join("\n\n");
}

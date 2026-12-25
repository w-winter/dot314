import { parseSkillBlock, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";

import { moveBeforeSplitSurrogate } from "../_shared/compaction-serialization.ts";
import { readGroundedSummaryBody } from "../_shared/grounded-compaction-record.ts";
import { readPromptExpansion } from "../_shared/prompt-expansion.ts";
import { DEFAULT_EXCERPT_CHARS, sourceFields } from "./retrieval.ts";
import { renderBody, selectedPath } from "./session-transcript.mts";

const DEFAULT_PAGE_CHARS = 12_000;
const parts = ["messages", "summary"] as const;

export function intentParameters(ceiling: number) {
    return Type.Object({
        ...sourceFields,
        part: Type.Optional(Type.Enum(parts, { type: "string", description: "User messages (default) or the latest compaction summary separately." })),
        cursor: Type.Optional(Type.String({ description: "Continue with nextCursor. Message pages go backward, oldest first within each page." })),
        maxChars: Type.Optional(Type.Integer({
            minimum: 1,
            description: "Page size in characters. Default " + Math.min(DEFAULT_PAGE_CHARS, ceiling) +
                "; scripts can request " + ceiling + " and filter before emitting.",
        })),
    }, { additionalProperties: false });
}

const userItem = Type.Object({
    entryId: Type.String(), timestamp: Type.String(), text: Type.String(), truncated: Type.Boolean(),
});
const sourceFieldsOut = { sessionId: Type.String(), atEntryId: Type.Union([Type.String(), Type.Null()]) };
const nextCursor = Type.Optional(Type.String());
const messagesPage = Type.Object({
    ...sourceFieldsOut, part: Type.Literal("messages"), messages: Type.Array(userItem),
    openingMessage: Type.Optional(userItem), summaryEntryId: Type.Optional(Type.String()), nextCursor,
});
export const intentOutput = Type.Union([
    messagesPage,
    Type.Object({ ...sourceFieldsOut, part: Type.Literal("summary"), summaryEntryId: Type.String(), text: Type.String(), nextCursor }),
    Type.Object({ ...sourceFieldsOut, part: Type.Literal("summary"), summaryEntryId: Type.Null(), text: Type.Null() }),
]);

type Request = Static<ReturnType<typeof intentParameters>>;
type UserItem = Static<typeof userItem>;
type MessagePage = Static<typeof messagesPage>;
type Page = Static<typeof intentOutput>;
type Source = Pick<Page, "sessionId" | "atEntryId">;

const cursorSchema = Type.Tuple([
    Type.String(), Type.String(), Type.Enum(parts), Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
]);

function encodeCursor(source: Source, part: Page["part"], position: number) {
    return Buffer.from(JSON.stringify([source.sessionId, source.atEntryId, part, position])).toString("base64url");
}

function decodeCursor(cursor: string, sessionId: string, part: Page["part"], atEntryId?: string) {
    let value: unknown;
    try {
        value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    } catch (cause) {
        if (!(cause instanceof SyntaxError)) throw cause;
        throw new Error("Invalid cursor encoding", { cause });
    }
    if (!Check(cursorSchema, value)) throw new Error("Invalid cursor");
    const [id, endpoint, view, position] = value;
    if (encodeCursor({ sessionId: id, atEntryId: endpoint }, view, position) !== cursor) throw new Error("Invalid cursor");
    if (id !== sessionId || view !== part || (atEntryId !== undefined && atEntryId !== endpoint)) {
        throw new Error("Cursor does not match session, part or atEntryId");
    }
    return { endpoint, position };
}

function projectUser(entryId: string, timestamp: string, text: string): UserItem {
    let expansion;
    try {
        expansion = readPromptExpansion(text);
    } catch (cause) {
        if (!(cause instanceof Error)) throw cause;
        throw new Error("Entry " + entryId + ": " + cause.message, { cause });
    }
    if (expansion) {
        const { source, text: template, userTextRanges } = expansion;
        const values = userTextRanges.map(([start, end]) => template.slice(start, end));
        return { entryId, timestamp, text: ["[Template: " + source + "]", ...values].join("\n"), truncated: true };
    }
    const skill = parseSkillBlock(text);
    if (skill && !skill.location.endsWith(".template.md")) {
        // parseSkillBlock trims userMessage. Slice the original suffix to preserve whitespace.
        const end = text.indexOf("\n") + 1 + skill.content.length + "\n</skill>".length;
        return { entryId, timestamp, text: "/skill:" + skill.name + text.slice(end), truncated: true };
    }
    return { entryId, timestamp, text, truncated: false };
}

function userMessages({ branch, edits }: ReturnType<typeof selectedPath>, signal?: AbortSignal) {
    const items: UserItem[] = [];
    for (const entry of branch) {
        signal?.throwIfAborted();
        if (entry.type !== "message" || entry.message.role !== "user") continue;
        const body = renderBody(entry, edits.get(entry.id));
        if (body) items.push(projectUser(entry.id, entry.timestamp, body.text));
    }
    return items;
}

function formatItem(item: UserItem, opening = false) {
    const recovery = item.truncated ? " [shortened; session_read from offset=0, follow nextOffset]" : "";
    return "\n\n" + (opening ? "Opening preview" : "User") + " entryId=" + item.entryId + " " + item.timestamp + recovery + "\n" + item.text;
}

function formatPage(page: Page) {
    let header = "sessionId=" + page.sessionId + " atEntryId=" + page.atEntryId + " part=" + page.part;
    if (page.summaryEntryId) header += " summaryEntryId=" + page.summaryEntryId;
    if ("nextCursor" in page) header += "\nnextCursor=" + page.nextCursor + " (pass as cursor to continue)";
    if (page.part === "summary") return header + "\n\n" + (page.text ?? "No compaction summary at this point.");
    if (page.openingMessage) header += formatItem(page.openingMessage, true);
    return header + page.messages.map(item => formatItem(item)).join("");
}

function pageSize(page: Page) {
    return Math.max(formatPage(page).length, JSON.stringify(page).length);
}

function requireSpace(limit: number, minimum: number) {
    if (minimum > limit) throw new Error("Page needs at least " + minimum + " characters. Increase maxChars.");
}

// Search only the one oversized item or summary slice, never the accumulated message array.
function fit<T>(maximum: number, candidate: (length: number) => T, fits: (value: T) => boolean): T {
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

function summaryPage(source: Source, summaryEntryId: string, body: string, offset: number, limit: number): Page {
    if (offset && (offset >= body.length || moveBeforeSplitSurrogate(body, 0, offset) !== offset)) {
        throw new Error("Invalid summary cursor offset");
    }
    const base = { ...source, part: "summary" as const, summaryEntryId };
    const slice = (length: number) => {
        const end = moveBeforeSplitSurrogate(body, offset, offset + length);
        return { ...base, text: body.slice(offset, end), nextCursor: encodeCursor(source, "summary", end) };
    };
    const remaining = body.length - offset;
    if (!remaining) return { ...base, text: "" };
    const first = moveBeforeSplitSurrogate(body, offset, offset + 1) === offset ? 2 : 1;
    const minimum = pageSize(slice(first));
    if (remaining <= Math.max(limit, minimum)) {
        const complete = { ...base, text: body.slice(offset) };
        const size = pageSize(complete);
        if (size <= limit || size <= minimum) return complete;
    }
    requireSpace(limit, minimum);
    return fit(Math.min(remaining, limit), slice, page => pageSize(page) <= limit);
}

function preview(item: UserItem, side: number): UserItem {
    const { text } = item;
    if (text.length <= side * 2) return item;
    const head = moveBeforeSplitSurrogate(text, 0, side) || 2;
    const tail = moveBeforeSplitSurrogate(text, 0, text.length - side);
    if (head >= tail) return item;
    const notice = " [… " + (tail - head) + " characters omitted …] ";
    return { ...item, text: text.slice(0, head) + notice + text.slice(tail), truncated: true };
}

const SIDE_CHARS = DEFAULT_EXCERPT_CHARS / 2;

// Track both representations separately: JSON escaping and the readable recovery hints cost different amounts.
function fillMessages(page: MessagePage, items: UserItem[], end: number, limit: number) {
    let readable = formatPage(page).length;
    let structured = JSON.stringify(page).length;
    for (let i = end - 1; i >= 0; i--) {
        const item = preview(items[i], SIDE_CHARS);
        readable += formatItem(item).length;
        structured += JSON.stringify(item).length + (page.messages.length ? 1 : 0);
        if (readable > limit || structured > limit) break;
        page.messages.push(item);
    }
    page.messages.reverse();
    return Math.max(readable, structured);
}

function minimumPreview(item: UserItem) {
    const small = preview(item, 1);
    return formatItem(small).length < formatItem(item).length ? small : item;
}

function messagePage(base: MessagePage, items: UserItem[], position: number | undefined, limit: number): MessagePage {
    if (position !== undefined && position >= items.length) throw new Error("Invalid messages cursor position");
    const end = position ?? items.length;
    if (!end) return base;
    const newest = items[end - 1];
    const opening = position === undefined && end > 1 ? items[0] : undefined;
    const page: MessagePage = { ...base, messages: [minimumPreview(newest)] };
    if (end > 1) page.nextCursor = encodeCursor(base, "messages", end - 1);
    if (opening) page.openingMessage = minimumPreview(opening);
    const minimum = pageSize(page);

    // A complete page can be smaller than a partial one because it needs no cursor or separate opener.
    const completeSize = fillMessages(base, items, end, Math.max(minimum, limit));
    if (completeSize <= limit || completeSize <= minimum) return base;
    requireSpace(limit, minimum);

    page.messages = [fit(SIDE_CHARS, side => preview(newest, side),
        item => pageSize({ ...page, messages: [item] }) <= limit)];
    if (opening) {
        page.openingMessage = fit(SIDE_CHARS, side => preview(opening, side),
            item => pageSize({ ...page, openingMessage: item }) <= limit);
    }
    fillMessages(page, items, end - 1, limit);
    const start = end - page.messages.length;
    if (start) page.nextCursor = encodeCursor(base, "messages", start);
    return page;
}

/** Read one bounded page. A continuation always uses the first call's endpoint, even after navigation. */
export function readIntentPage(manager: ExtensionContext["sessionManager"], request: Request, ceiling: number, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const { part = "messages", maxChars = DEFAULT_PAGE_CHARS, cursor, atEntryId } = request;
    if (!Number.isInteger(maxChars) || maxChars <= 0) throw new Error("maxChars must be a positive integer");
    const limit = Math.min(maxChars, ceiling);
    const sessionId = manager.getSessionId();
    const resume = cursor === undefined ? undefined : decodeCursor(cursor, sessionId, part, atEntryId);
    const source = { sessionId, atEntryId: resume?.endpoint ?? atEntryId ?? manager.getLeafId() };
    const path = selectedPath(manager, source.atEntryId, signal);
    const { checkpoint } = path;

    let page: Page;
    if (part === "summary") {
        if (resume && !checkpoint) throw new Error("No compaction for summary cursor");
        page = checkpoint
            ? summaryPage(source, checkpoint.id, readGroundedSummaryBody(checkpoint), resume?.position ?? 0, limit)
            : { ...source, part, summaryEntryId: null, text: null };
    } else {
        page = messagePage({
            ...source, part, messages: [], ...(checkpoint && { summaryEntryId: checkpoint.id }),
        }, userMessages(path, signal), resume?.position, limit);
    }
    signal?.throwIfAborted();
    const text = formatPage(page);
    requireSpace(limit, Math.max(text.length, JSON.stringify(page).length));
    return { text, page };
}

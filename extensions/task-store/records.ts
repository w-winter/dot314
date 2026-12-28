import { isAbsolute } from "node:path";

import { Type, type Static } from "typebox";

/** `invalid`, `not-found` and `busy` leave stored data unchanged and can be corrected or retried by the caller. */
export type ErrorCode = "invalid" | "not-found" | "busy" | "storage" | "incompatible";

/** Messages name the operation and task ID. They never contain task text, search text or credentials. */
export class TaskStoreError extends Error {
    readonly code: ErrorCode;

    constructor(code: ErrorCode, message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = "TaskStoreError";
        this.code = code;
    }
}

const strict = { additionalProperties: false };
const nonEmpty = (description?: string) => Type.String({ minLength: 1, description });
const optional = (description?: string) => Type.Optional(nonEmpty(description));
const nullable = Type.Union([Type.String(), Type.Null()]);

export const statuses = ["open", "done", "dropped"] as const;
export const statusSchema = Type.Enum(statuses, { type: "string" });
export type Status = Static<typeof statusSchema>;

/** Where a task was created. The capture point is Pi's position in the session at that moment, not an instruction. */
export const originSchema = Type.Object({ sessionId: nonEmpty(), sessionPath: nullable, capturePoint: nullable }, strict);
export type Origin = Static<typeof originSchema>;

const note = optional("What this source establishes");

export const sessionLinkSchema = Type.Object({
    kind: Type.Literal("session"),
    sessionId: nonEmpty(),
    sessionPath: optional(),
    entryId: optional("The exact message, for example the user's instruction"),
    atEntryId: optional("Read history through this entry when a specific revision matters"),
    note,
}, strict);
export const fileLinkSchema = Type.Object({
    kind: Type.Literal("file"), path: nonEmpty(), revision: optional("Commit or version"), note,
}, strict);
export const externalLinkSchema = Type.Object({
    kind: Type.Literal("external"), target: nonEmpty("Issue key, pull request or URL"), note,
}, strict);
const linkSchema = Type.Union([sessionLinkSchema, fileLinkSchema, externalLinkSchema]);
export type Link = Static<typeof linkSchema>;

const content = {
    title: Type.String(),
    body: Type.String(),
    tags: Type.Array(Type.String()),
    refs: Type.Array(linkSchema),
};
export const draftSchema = Type.Object({
    title: content.title,
    body: Type.Optional(content.body),
    tags: Type.Optional(content.tags),
    refs: Type.Optional(content.refs),
}, strict);
export type Draft = Static<typeof draftSchema>;

/** Omitted fields keep their stored value. Supplied tags and refs replace the whole stored list. */
export const changesSchema = Type.Object({
    ...Type.Partial(draftSchema).properties,
    status: Type.Optional(statusSchema),
}, strict);
export type Changes = Static<typeof changesSchema>;

export const summarySchema = Type.Object({
    id: Type.String(),
    title: content.title,
    status: statusSchema,
    tags: content.tags,
    cwd: Type.String(),
    projectRoot: Type.String(),
    pinnedSessions: Type.Array(Type.String()),
    updatedAt: Type.String(),
    revision: Type.Integer({ minimum: 1 }),
});
export type Summary = Static<typeof summarySchema>;

export const taskSchema = Type.Object({
    ...summarySchema.properties,
    body: content.body,
    createdAt: Type.String(),
    origin: originSchema,
    refs: content.refs,
});
export type Task = Static<typeof taskSchema>;

export const formatId = (row: number | bigint) => "T" + row;

export function parseId(id: string): number {
    const row = /^T([1-9]\d{0,14})$/i.exec(id.trim())?.[1];
    if (!row) throw new TaskStoreError("invalid", "Task IDs look like T42");
    return Number(row);
}

function normalizeTitle(title: string): string {
    const line = title.replace(/[\s\p{Cc}]+/gu, " ").trim();
    if (!line) throw new TaskStoreError("invalid", "A task needs a title");
    return line;
}

function normalizeTags(tags: readonly string[]): string[] {
    const normalized = tags.map(tag => tag.replace(/[\s\p{Cc}]+/gu, " ").trim());
    if (normalized.some(tag => !tag || tag.includes(","))) {
        throw new TaskStoreError("invalid", "Tags cannot be empty or contain commas");
    }
    return [...new Set(normalized)];
}

/** Return the supplied fields in stored form. */
export function normalizeChanges(changes: Changes): Changes {
    const { title, tags, refs } = changes;
    if (refs?.some(ref => ref.kind === "file" && !isAbsolute(ref.path))) {
        throw new TaskStoreError("invalid", "File links need an absolute path");
    }
    return {
        ...changes,
        ...(title !== undefined && { title: normalizeTitle(title) }),
        ...(tags && { tags: normalizeTags(tags) }),
    };
}

const statusFilters = [...statuses, "closed", "all"] as const;
export type StatusFilter = typeof statusFilters[number];
export const statusFilterSchema = Type.Enum(statusFilters, { type: "string" });

/** `query` is literal text. `project` matches part of the project or working directory path, and `session` the start of a linked session ID. */
export type Filter = { query?: string; status?: StatusFilter; tag?: string; project?: string; session?: string };

const SEARCH_FILTER = /(?:^|\s)(status|tag|project|session):("[^"]*"|\S*)/g;

/** Parse the operator's search line, for example `status:all tag:auth ISSUE-412`. Everything else is literal text. */
export function parseSearch(text: string): Filter {
    const filter: Filter = { query: text.replaceAll(SEARCH_FILTER, " ").trim() };
    for (const [, name, raw] of text.matchAll(SEARCH_FILTER)) {
        const value = raw.replaceAll('"', "");
        if (!value) continue;
        if (name === "tag") filter.tag = value;
        else if (name === "project") filter.project = value;
        else if (name === "session") filter.session = value;
        else {
            filter.status = statusFilters.find(status => status === value);
            if (!filter.status) throw new TaskStoreError("invalid", "Status filters are " + statusFilters.join(", "));
        }
    }
    return filter;
}

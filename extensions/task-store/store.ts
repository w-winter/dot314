import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, linkSync, lstatSync, openSync, rmSync, writeFileSync } from "node:fs";
import { sep } from "node:path";
import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from "node:sqlite";

import { Type, type Static } from "typebox";
import { Check } from "typebox/value";

import {
    externalLinkSchema, fileLinkSchema, formatId, normalizeChanges, originSchema, parseId, sessionLinkSchema,
    summarySchema, taskSchema, TaskStoreError,
    type Changes, type Draft, type Filter, type Link, type Origin, type StatusFilter, type Summary, type Task,
} from "./records.ts";
import { canonicalDir, resolveProjectRoot } from "./sources.ts";

export type UpdateResult = { outcome: "updated"; task: Task } | { outcome: "conflict"; id: string; revision: number };
export type PageRequest = { limit: number; cursor?: string };
export type Page = { items: Summary[]; nextCursor?: string };
export type ProjectScope = { root: string; sessionId: string };
export type FindOptions = { scope?: ProjectScope; page?: PageRequest };
export type BrowseResult = {
    open: Summary[];
    closed: Summary[];
    openCount: number;
    closedCount: number;
    mode: "default" | StatusFilter;
};
export type PinnedWork = { id: string; title: string };

const FORMAT_VERSION = 1;
/** Marks the SQLite file as task-store's (ASCII "tsks"), so another program's database with the same user_version is refused. */
const APPLICATION_ID = 0x74736b73;
/** Writers hold the lock for milliseconds. This judgment call bounds how long a stuck process can freeze the terminal. */
const BUSY_TIMEOUT_MS = 1_000;
const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;
export const DEFAULT_RECENT_CLOSED = 10;

const TABLES = `
    CREATE TABLE items (
        id INTEGER PRIMARY KEY,
        title TEXT NOT NULL CHECK (trim(title) <> ''),
        body TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'dropped')),
        tags TEXT NOT NULL CHECK (json_type(tags) = 'array'),
        cwd TEXT NOT NULL,
        project_root TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1)
    ) STRICT;
    CREATE TABLE refs (
        id INTEGER PRIMARY KEY,
        item_id INTEGER NOT NULL REFERENCES items(id),
        kind TEXT NOT NULL CHECK (kind IN ('origin', 'session', 'file', 'external')),
        value TEXT NOT NULL CHECK (json_type(value) = 'object'),
        note TEXT
    ) STRICT;
    CREATE INDEX refs_by_item ON refs(item_id);
    CREATE UNIQUE INDEX one_origin ON refs(item_id) WHERE kind = 'origin';
    CREATE TABLE pins (
        item_id INTEGER NOT NULL REFERENCES items(id),
        session_id TEXT NOT NULL CHECK (trim(session_id) <> ''),
        pinned_at TEXT NOT NULL,
        PRIMARY KEY (item_id, session_id)
    ) STRICT;
    CREATE INDEX pins_by_session ON pins(session_id);
    CREATE VIRTUAL TABLE items_fts USING fts5(title, body, tags, refs, content='', contentless_delete=1);
    PRAGMA application_id = ${APPLICATION_ID};
    PRAGMA user_version = ${FORMAT_VERSION};
`;

const PINS_SUBQUERY = `(
    SELECT json_group_array(session_id ORDER BY pinned_at, session_id)
    FROM pins WHERE pins.item_id = items.id
) AS pins`;

const SUMMARY = `SELECT items.*, ${PINS_SUBQUERY} FROM items`;

// One statement reads a task, its refs and its pins, so a concurrent write cannot separate them.
const ITEM = `
    SELECT items.*, ${PINS_SUBQUERY}, (
        SELECT json_group_array(json_object('kind', kind, 'value', json(value), 'note', note) ORDER BY refs.id)
        FROM refs WHERE refs.item_id = items.id
    ) AS refs
    FROM items`;

const summaryRow = Type.Object({
    id: Type.Integer(), title: Type.String(), status: Type.String(), tags: Type.String(), cwd: Type.String(),
    project_root: Type.String(), pins: Type.String(), updated_at: Type.String(), revision: Type.Integer(),
});
const itemRow = Type.Object({
    ...summaryRow.properties, body: Type.String(), created_at: Type.String(), refs: Type.String(),
});
const pinnedRow = Type.Object({ id: Type.Integer(), title: Type.String() });
const countRow = Type.Object({ open_count: Type.Integer(), closed_count: Type.Integer() });
const storedNote = Type.Union([Type.String(), Type.Null()]);
const storedRefs = Type.Array(Type.Union([
    Type.Object({ kind: Type.Literal("origin"), value: originSchema }),
    Type.Object({ kind: Type.Literal("session"), value: Type.Omit(sessionLinkSchema, ["kind"]), note: storedNote }),
    Type.Object({ kind: Type.Literal("file"), value: Type.Omit(fileLinkSchema, ["kind"]), note: storedNote }),
    Type.Object({ kind: Type.Literal("external"), value: Type.Omit(externalLinkSchema, ["kind"]), note: storedNote }),
]));

type RefKind = Static<typeof storedRefs>[number]["kind"];
/** Flat reference fields as written. Reading them back checks the full schema for each kind. */
type RefValue = Record<string, string | null | undefined>;
type Row = Record<string, SQLOutputValue>;

const sqliteError = Type.Object({ errcode: Type.Integer(), errstr: Type.String() });
const cursorSchema = Type.Tuple([Type.String(), Type.Integer()]);

function unreadable(id: string): TaskStoreError {
    return new TaskStoreError("storage", `The stored record for ${id} is not readable by this version of task-store`);
}

function decodeSummary(row: Row): Summary {
    if (!Check(summaryRow, row)) throw unreadable("a task");
    const summary = {
        id: formatId(row.id), title: row.title, status: row.status, tags: JSON.parse(row.tags), cwd: row.cwd,
        projectRoot: row.project_root, pinnedSessions: JSON.parse(row.pins), updatedAt: row.updated_at, revision: row.revision,
    };
    if (!Check(summarySchema, summary)) throw unreadable(summary.id);
    return summary;
}

function decodeTask(row: Row): Task {
    const summary = decodeSummary(row);
    if (!Check(itemRow, row)) throw unreadable(summary.id);
    const stored: unknown = JSON.parse(row.refs);
    if (!Check(storedRefs, stored)) throw unreadable(summary.id);
    let origin: Origin | undefined;
    const refs: Link[] = [];
    for (const ref of stored) {
        if (ref.kind === "origin") {
            origin = ref.value;
            continue;
        }
        const note = ref.note === null ? {} : { note: ref.note };
        if (ref.kind === "file") refs.push({ kind: ref.kind, ...ref.value, ...note });
        else if (ref.kind === "external") refs.push({ kind: ref.kind, ...ref.value, ...note });
        else refs.push({ kind: ref.kind, ...ref.value, ...note });
    }
    const task = { ...summary, body: row.body, createdAt: row.created_at, origin, refs };
    if (!Check(taskSchema, task)) throw unreadable(summary.id);
    return task;
}

/** Text that finds a task through its ID and sources. Session paths are left out because they repeat directory names. */
function sourceText(task: Task): string {
    const values = task.refs.flatMap(ref =>
        Object.entries(ref).flatMap(([key, value]) => key === "kind" || key === "sessionPath" ? [] : [value]));
    return [task.id, task.origin.sessionId, ...values].join("\n");
}

/** Quote each term as an FTS5 phrase so operators and punctuation stay plain text rather than query syntax. Terms match word beginnings. */
function matchExpression(query: string): string {
    const terms = query.split(/[\s\p{Cc}]+/u).filter(Boolean);
    return terms.map(term => `"${term.replaceAll('"', '""')}"*`).join(" ");
}

function invalidCursor(cause?: unknown): TaskStoreError {
    return new TaskStoreError("invalid", "Invalid cursor. Use nextCursor from the last page you read", { cause });
}

function decodeCursor(cursor: string): Static<typeof cursorSchema> {
    const text = Buffer.from(cursor, "base64url").toString("utf8");
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch (cause) {
        if (!(cause instanceof SyntaxError)) throw cause;
        throw invalidCursor(cause);
    }
    if (!Check(cursorSchema, value)) throw invalidCursor();
    return value;
}

/** Translate SQLite failures into a category. Other errors, including TaskStoreError, pass through. */
function run<T>(operation: string, work: () => T): T {
    try {
        return work();
    } catch (error) {
        if (!Check(sqliteError, error)) throw error;
        const primary = error.errcode & 0xff;
        const [code, reason] = primary === SQLITE_BUSY || primary === SQLITE_LOCKED
            ? ["busy", "another Pi process is using the database. Nothing was changed; try again"] as const
            : ["storage", "SQLite reported " + error.errstr] as const;
        throw new TaskStoreError(code, `Could not ${operation}: ${reason}`, { cause: error });
    }
}

/** Create new files with 0600 permissions. Check an existing file's format before changing its permissions. */
function openPrivate(path: string): DatabaseSync {
    try {
        closeSync(openSync(path, "ax", 0o600));
    } catch (cause) {
        const reason = cause instanceof Error && "code" in cause ? cause.code : "unknown failure";
        if (reason !== "EEXIST") throw new TaskStoreError("storage", `Could not open the task database: ${reason}`, { cause });
    }
    return run("open the task database", () => new DatabaseSync(path, { timeout: BUSY_TIMEOUT_MS, enableForeignKeyConstraints: true }));
}

function restrictAccess(path: string, suffix: string): void {
    try {
        const file = lstatSync(path + suffix);
        if (!file.isFile()) throw new TaskStoreError("storage", `tasks.sqlite${suffix} is not a regular file`);
        if (file.mode & 0o077) chmodSync(path + suffix, 0o600);
    } catch (cause) {
        if (cause instanceof TaskStoreError) throw cause;
        const reason = cause instanceof Error && "code" in cause ? cause.code : "unknown failure";
        if (suffix && reason === "ENOENT") return;
        throw new TaskStoreError("storage", `Could not restrict permissions on tasks.sqlite${suffix}: ${reason}`, { cause });
    }
}

function buildWhere(filter: Filter, scope?: ProjectScope) {
    const where: string[] = [];
    const params: Record<string, SQLInputValue> = {};
    const add = (condition: string, values: Record<string, SQLInputValue>) => {
        where.push(condition);
        Object.assign(params, values);
    };
    const { tag, project, session } = filter;
    const match = matchExpression(filter.query ?? "");
    if (scope) {
        const prefix = scope.root.endsWith(sep) ? scope.root : scope.root + sep;
        add(`(
            project_root = :scopeRoot OR substr(project_root, 1, length(:scopePrefix)) = :scopePrefix
            OR cwd = :scopeRoot OR substr(cwd, 1, length(:scopePrefix)) = :scopePrefix
            OR EXISTS (SELECT 1 FROM pins WHERE pins.item_id = items.id AND pins.session_id = :scopeSession)
        )`, { scopeRoot: scope.root, scopePrefix: prefix, scopeSession: scope.sessionId });
    }
    if (match) add("items.id IN (SELECT rowid FROM items_fts WHERE items_fts MATCH :match)", { match });
    if (tag) add("EXISTS (SELECT 1 FROM json_each(items.tags) WHERE value = :tag COLLATE NOCASE)", { tag });
    if (project) {
        add("(instr(lower(cwd), lower(:project)) > 0 OR instr(lower(project_root), lower(:project)) > 0)", { project });
    }
    if (session) {
        add(`(EXISTS (SELECT 1 FROM pins WHERE pins.item_id = items.id AND instr(pins.session_id, :session) = 1)
            OR EXISTS (SELECT 1 FROM refs WHERE refs.item_id = items.id AND instr(value ->> 'sessionId', :session) = 1))`, { session });
    }
    return { where, params };
}

function addStatusFilter(where: string[], params: Record<string, SQLInputValue>, status: StatusFilter): void {
    if (status === "all") return;
    if (status === "closed") {
        where.push("status IN ('done', 'dropped')");
        return;
    }
    where.push("status = :status");
    params.status = status;
}

/** Owns the SQLite database, optimistic revisions, search, and per-session pins. All methods are synchronous. */
export class Store {
    readonly #db: DatabaseSync;

    constructor(path: string) {
        this.#db = openPrivate(path);
        try {
            run("open the task database", () => {
                this.#initialize();
                // New SQLite sidecars inherit the database mode, but existing ones keep their old mode.
                for (const suffix of ["", "-wal", "-shm"]) restrictAccess(path, suffix);
                this.#db.exec("PRAGMA journal_mode = WAL");
            });
        } catch (error) {
            this.#db.close();
            throw error;
        }
    }

    #isInitialized(): boolean {
        const header = this.#db.prepare(`
            SELECT application_id, user_version, NOT EXISTS (SELECT 1 FROM sqlite_schema) AS empty
            FROM pragma_application_id, pragma_user_version
        `).get();
        if (header?.application_id === APPLICATION_ID && header.user_version === FORMAT_VERSION) return true;
        if (header?.application_id === 0 && header.user_version === 0 && header.empty === 1) return false;
        throw new TaskStoreError("incompatible", "tasks.sqlite has a format this version of task-store does not support. The file was not changed");
    }

    #initialize(): void {
        if (this.#isInitialized()) return;
        // Decide under the write lock, because another process may be creating the tables at the same time.
        this.#transaction(() => {
            if (!this.#isInitialized()) this.#db.exec(TABLES);
        });
    }

    #transaction<T>(work: () => T): T {
        this.#db.exec("BEGIN IMMEDIATE");
        try {
            const result = work();
            this.#db.exec("COMMIT");
            return result;
        } catch (error) {
            if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
            throw error;
        }
    }

    close(): void {
        if (this.#db.isOpen) this.#db.close();
    }

    #load(id: string): Task {
        const row = this.#db.prepare(`${ITEM} WHERE items.id = :id`).get({ id: parseId(id) });
        if (row) return decodeTask(row);
        throw new TaskStoreError("not-found", `There is no task ${id}`);
    }

    #insertRef(task: Task, kind: RefKind, value: RefValue, note: string | null): void {
        this.#db.prepare("INSERT INTO refs (item_id, kind, value, note) VALUES (?, ?, ?, ?)")
            .run(parseId(task.id), kind, JSON.stringify(value), note);
    }

    /** Write links and search text for a task that has none. */
    #insertLinks(task: Task): void {
        for (const { kind, note = null, ...value } of task.refs) {
            this.#insertRef(task, kind, value, note);
        }
        this.#db.prepare("INSERT INTO items_fts (rowid, title, body, tags, refs) VALUES (?, ?, ?, ?, ?)")
            .run(parseId(task.id), task.title, task.body, task.tags.join(" "), sourceText(task));
    }

    /** Save a new task. `cwd` is normalized and paired with its resolved Git or directory project root. */
    create(draft: Draft, origin: Origin, cwd: string, options?: { pin?: boolean }): Task {
        const { title, body = "", tags = [], refs = [] } = { ...draft, ...normalizeChanges(draft) };
        const normalizedCwd = canonicalDir(cwd);
        const projectRoot = resolveProjectRoot(normalizedCwd);
        const pin = options?.pin === true;
        return run("save the task", () => this.#transaction(() => {
            const now = new Date().toISOString();
            const { lastInsertRowid } = this.#db.prepare(
                "INSERT INTO items (title, body, tags, cwd, project_root, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            ).run(title, body, JSON.stringify(tags), normalizedCwd, projectRoot, now, now);
            const id = formatId(lastInsertRowid);
            const task: Task = {
                id, title, body, status: "open", tags, cwd: normalizedCwd, projectRoot,
                pinnedSessions: pin ? [origin.sessionId] : [],
                createdAt: now, updatedAt: now, revision: 1, origin, refs,
            };
            this.#insertRef(task, "origin", origin, null);
            this.#insertLinks(task);
            if (pin) {
                this.#db.prepare("INSERT INTO pins (item_id, session_id, pinned_at) VALUES (?, ?, ?)")
                    .run(lastInsertRowid, origin.sessionId, now);
            }
            return task;
        }));
    }

    /** List matching tasks, latest change first. Default status is open. Without `page`, returns every match. */
    find(filter: Filter, options?: FindOptions): Page {
        const { where, params } = buildWhere(filter, options?.scope);
        addStatusFilter(where, params, filter.status ?? "open");
        const page = options?.page;
        if (page?.cursor !== undefined) {
            const [updatedAt, id] = decodeCursor(page.cursor);
            where.push("(updated_at, items.id) < (:updatedAt, :id)");
            Object.assign(params, { updatedAt, id });
        }
        const conditions = where.length ? "WHERE " + where.join(" AND ") : "";
        // Read one row past the page to learn whether another page exists. SQLite treats a negative limit as unlimited.
        params.limit = page ? page.limit + 1 : -1;
        const items = run("search tasks", () => this.#db.prepare(
            `${SUMMARY} ${conditions} ORDER BY updated_at DESC, items.id DESC LIMIT :limit`,
        ).all(params)).map(decodeSummary);
        if (!page || items.length <= page.limit) return { items };
        const shown = items.slice(0, page.limit);
        const last = shown[shown.length - 1];
        const nextCursor = Buffer.from(JSON.stringify([last.updatedAt, parseId(last.id)])).toString("base64url");
        return { items: shown, nextCursor };
    }

    /**
     * Browse for human UIs: counts plus open and closed tasks, latest change first. Without a status filter, an unfiltered view
     * shows only the `recentClosedLimit` most recently updated closed tasks, while a search or other filter shows every match.
     */
    browse(filter: Filter, recentClosedLimit = DEFAULT_RECENT_CLOSED): BrowseResult {
        const { where, params } = buildWhere(filter);
        const baseConditions = where.length ? "WHERE " + where.join(" AND ") : "";
        const counts = run("count tasks", () => this.#db.prepare(`
            SELECT
                COALESCE(SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END), 0) AS open_count,
                COALESCE(SUM(CASE WHEN status IN ('done', 'dropped') THEN 1 ELSE 0 END), 0) AS closed_count
            FROM items ${baseConditions}
        `).get(params));
        if (!Check(countRow, counts)) throw unreadable("task counts");
        const query = (extra: string, limit = -1) => {
            const allWhere = [...where, ...(extra ? [extra] : [])];
            const clause = allWhere.length ? "WHERE " + allWhere.join(" AND ") : "";
            return run("browse tasks", () => this.#db.prepare(
                `${SUMMARY} ${clause} ORDER BY updated_at DESC, items.id DESC LIMIT :limit`,
            ).all({ ...params, limit })).map(decodeSummary);
        };
        const mode = filter.status ?? "default";
        if (mode === "default") {
            return {
                open: query("status = 'open'"),
                closed: query("status IN ('done', 'dropped')", where.length ? -1 : recentClosedLimit),
                openCount: counts.open_count,
                closedCount: counts.closed_count,
                mode,
            };
        }
        if (mode === "open") {
            return { open: query("status = 'open'"), closed: [], openCount: counts.open_count, closedCount: counts.closed_count, mode };
        }
        if (mode === "all") {
            return {
                open: query("status = 'open'"),
                closed: query("status IN ('done', 'dropped')"),
                openCount: counts.open_count,
                closedCount: counts.closed_count,
                mode,
            };
        }
        const closedClause = mode === "closed" ? "status IN ('done', 'dropped')" : `status = '${mode}'`;
        return { open: [], closed: query(closedClause), openCount: counts.open_count, closedCount: counts.closed_count, mode };
    }

    get(id: string): Task {
        return run(`read ${id}`, () => this.#load(id));
    }

    /** Change the supplied fields if `expectedRevision` is current. Per-session pins are never affected. */
    update(id: string, expectedRevision: number, changes: Changes): UpdateResult {
        if (!Object.keys(changes).length) throw new TaskStoreError("invalid", `Name at least one field of ${id} to change`);
        const normalized = normalizeChanges(changes);
        return run(`update ${id}`, () => this.#transaction(() => {
            const current = this.#load(id);
            if (current.revision !== expectedRevision) return { outcome: "conflict", id: current.id, revision: current.revision };
            const updatedAt = new Date().toISOString();
            const next: Task = { ...current, ...normalized, revision: current.revision + 1, updatedAt };
            const row = parseId(current.id);
            this.#db.prepare(`
                UPDATE items SET title = ?, body = ?, status = ?, tags = ?, updated_at = ?, revision = ? WHERE id = ?
            `).run(next.title, next.body, next.status, JSON.stringify(next.tags), next.updatedAt, next.revision, row);
            this.#db.prepare("DELETE FROM refs WHERE item_id = ? AND kind <> 'origin'").run(row);
            this.#db.prepare("DELETE FROM items_fts WHERE rowid = ?").run(row);
            this.#insertLinks(next);
            return { outcome: "updated", task: next };
        }));
    }

    /** Pin an open task to a session so its title appears in that session's system prompt. Does not bump revision. */
    pin(id: string, sessionId: string): Task {
        if (!sessionId.trim()) throw new TaskStoreError("invalid", "A session ID is required to pin a task");
        return run(`pin ${id}`, () => this.#transaction(() => {
            const task = this.#load(id);
            if (task.status !== "open") throw new TaskStoreError("invalid", `${task.id} is ${task.status}. Reopen it before pinning it`);
            this.#db.prepare("INSERT OR IGNORE INTO pins (item_id, session_id, pinned_at) VALUES (?, ?, ?)")
                .run(parseId(task.id), sessionId, new Date().toISOString());
            return this.#load(id);
        }));
    }

    /** Remove a session's pin from a task. Works on open or closed tasks and does not bump revision. */
    unpin(id: string, sessionId: string): Task {
        return run(`unpin ${id}`, () => this.#transaction(() => {
            const task = this.#load(id);
            this.#db.prepare("DELETE FROM pins WHERE item_id = ? AND session_id = ?").run(parseId(task.id), sessionId);
            return this.#load(id);
        }));
    }

    /** Open tasks pinned to this session. */
    pinnedWork(sessionId: string): PinnedWork[] {
        const rows = run("read pinned tasks", () => this.#db.prepare(`
            SELECT items.id, items.title FROM items
            JOIN pins ON pins.item_id = items.id
            WHERE items.status = 'open' AND pins.session_id = :sessionId
            ORDER BY items.id
        `).all({ sessionId }));
        return rows.map(row => {
            if (!Check(pinnedRow, row)) throw unreadable("a pinned task");
            return { id: formatId(row.id), title: row.title };
        });
    }

    /** Serialize every task, its sources, and its pins from a single consistent read. */
    exportJson(): string {
        const items = run("export tasks", () => this.#db.prepare(`${ITEM} ORDER BY items.id`).all()).map(decodeTask);
        return JSON.stringify({ format: "pi-task-store", version: FORMAT_VERSION, exportedAt: new Date().toISOString(), items }, null, 2) + "\n";
    }
}

/** Write a new 0600 file. A hard link publishes it in one step and fails if the destination exists. */
export function writeExport(path: string, json: string): void {
    const draft = `${path}.${randomUUID()}.tmp`;
    try {
        writeFileSync(draft, json, { mode: 0o600, flag: "wx" });
        linkSync(draft, path);
    } catch (cause) {
        const code = cause instanceof Error && "code" in cause ? cause.code : undefined;
        if (code === "EEXIST") throw new TaskStoreError("invalid", `${path} already exists. Choose another export path`, { cause });
        throw new TaskStoreError("storage", `Could not export to ${path}: ${code ?? "unknown failure"}`, { cause });
    } finally {
        rmSync(draft, { force: true });
    }
}

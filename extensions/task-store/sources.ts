import { closeSync, openSync, readFileSync, readSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

import { Type } from "typebox";
import { Check } from "typebox/value";

import { TaskStoreError, type Task } from "./records.ts";

const sessionHeader = Type.Object({ type: Type.Literal("session"), id: Type.String({ minLength: 1 }) });
const fsError = Type.Object({ code: Type.String() });
/** Pi's header line holds an ID, a timestamp and two paths. */
const HEADER_BYTES = 65_536;

type HeaderLineResult =
    | { kind: "ok"; line: string }
    | { kind: "missing" }
    | { kind: "unreadable"; code: string }
    | { kind: "not-session" };

type SessionFileCheck =
    | { kind: "ok"; sessionId: string }
    | { kind: "missing" }
    | { kind: "unreadable"; code: string }
    | { kind: "not-session" };

export function resolvePath(cwd: string, path: string): string {
    return resolve(cwd, path.replace(/^~(?=\/|$)/, homedir()));
}

/** Return the real path when the directory exists, or the lexically resolved path otherwise. */
export function canonicalDir(path: string): string {
    const resolved = resolve(path);
    try {
        return realpathSync(resolved);
    } catch (error) {
        if (!Check(fsError, error)) throw error;
        if (error.code === "ENOENT" || error.code === "ENOTDIR") return resolved;
        throw error;
    }
}

/** Only these codes mean Git metadata is absent. Any other failure is reported, because guessing would file tasks under the wrong project. */
const ABSENT_CODES = new Set(["ENOENT", "ENOTDIR"]);

function unresolvedProject(reason: string, cause?: unknown): TaskStoreError {
    return new TaskStoreError("storage", `Could not resolve the project: ${reason}`, { cause });
}

/** Run a filesystem read of Git metadata, returning null only when the path does not exist. */
function readGitMetadata<T>(path: string, read: () => T): T | null {
    try {
        return read();
    } catch (error) {
        if (!Check(fsError, error)) throw error;
        if (ABSENT_CODES.has(error.code)) return null;
        throw unresolvedProject(`${path} could not be read (${error.code})`, error);
    }
}

function resolveWorktreeRoot(worktreeDir: string, dotGitFile: string): string {
    const content = readGitMetadata(dotGitFile, () => readFileSync(dotGitFile, "utf8")) ?? "";
    const rawGitDir = /^gitdir:\s*(.+)$/m.exec(content)?.[1]?.trim();
    if (!rawGitDir) throw unresolvedProject(`${dotGitFile} does not name a Git directory`);
    const gitDir = canonicalDir(resolve(worktreeDir, rawGitDir));
    const commonPath = join(gitDir, "commondir");
    const common = readGitMetadata(commonPath, () => readFileSync(commonPath, "utf8"));
    // A submodule's Git directory has no commondir, and the submodule is its own project.
    if (common === null) return worktreeDir;
    if (!common.trim()) throw unresolvedProject(`${commonPath} is empty`);
    const commonDir = canonicalDir(resolve(gitDir, common.trim()));
    return basename(commonDir) === ".git" ? dirname(commonDir) : commonDir;
}

/** Resolve the project root: the shared Git common root when inside a repo or worktree, otherwise `cwd`. */
export function resolveProjectRoot(cwd: string): string {
    const start = canonicalDir(cwd);
    let dir = start;
    for (;;) {
        const dotGit = join(dir, ".git");
        const stat = readGitMetadata(dotGit, () => statSync(dotGit));
        if (stat?.isDirectory()) return dir;
        if (stat?.isFile()) return resolveWorktreeRoot(dir, dotGit);
        const parent = dirname(dir);
        if (parent === dir) return start;
        dir = parent;
    }
}

/** Read only the first line of an absolute `.jsonl` regular file; never open other paths, including through a symlink. */
function readHeaderLine(path: string): HeaderLineResult {
    if (!isAbsolute(path) || !path.endsWith(".jsonl")) return { kind: "not-session" };
    try {
        const target = realpathSync(path);
        if (!target.endsWith(".jsonl") || !statSync(target).isFile()) return { kind: "not-session" };
        const buffer = Buffer.alloc(HEADER_BYTES);
        const file = openSync(target, "r");
        let length: number;
        try {
            length = readSync(file, buffer, 0, HEADER_BYTES, 0);
        } finally {
            closeSync(file);
        }
        const [line] = buffer.toString("utf8", 0, length).split("\n");
        return { kind: "ok", line };
    } catch (error) {
        if (!Check(fsError, error)) throw error;
        if (error.code === "ENOENT" || error.code === "ENOTDIR") return { kind: "missing" };
        return { kind: "unreadable", code: error.code };
    }
}

function inspectSessionFile(path: string): SessionFileCheck {
    const read = readHeaderLine(path);
    if (read.kind !== "ok") return read;
    try {
        const header: unknown = JSON.parse(read.line);
        return Check(sessionHeader, header) ? { kind: "ok", sessionId: header.id } : { kind: "not-session" };
    } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        return { kind: "not-session" };
    }
}

function checkFilePath(path: string): string | undefined {
    try {
        statSync(path);
        return undefined;
    } catch (error) {
        if (!Check(fsError, error)) throw error;
        if (error.code === "ENOENT" || error.code === "ENOTDIR") return `There is no file at ${path}`;
        return `The file at ${path} could not be checked (${error.code})`;
    }
}

function checkSessionPath(sessionId: string, sessionPath: string): string | undefined {
    const check = inspectSessionFile(sessionPath);
    switch (check.kind) {
        case "ok":
            return check.sessionId === sessionId ? undefined : `The file at ${sessionPath} is not session ${sessionId}`;
        case "missing":
            return `Session ${sessionId} has no file at ${sessionPath}. It may have moved, been deleted or never been saved`;
        case "unreadable":
            return `Session ${sessionId} at ${sessionPath} could not be read (${check.code})`;
        case "not-session":
            return `The file at ${sessionPath} is not a Pi session file for ${sessionId}`;
    }
}

/** Describe recorded sources that are not where the task says. Nothing is substituted for them. */
export function sourceProblems({ origin, refs }: Pick<Task, "origin" | "refs">): string[] {
    const problems = new Set<string>();
    if (origin.sessionPath === null) {
        problems.add(`Session ${origin.sessionId} was not saved to a file, so its messages may be unavailable`);
    }
    for (const ref of [{ kind: "session", ...origin } as const, ...refs]) {
        if (ref.kind === "external") continue;
        const problem = ref.kind === "file"
            ? checkFilePath(ref.path)
            : ref.sessionPath ? checkSessionPath(ref.sessionId, ref.sessionPath) : undefined;
        if (problem) problems.add(problem);
    }
    return [...problems];
}

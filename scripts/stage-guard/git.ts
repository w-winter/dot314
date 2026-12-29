import { spawnSync } from "node:child_process";
import {
    cpSync,
    existsSync,
    linkSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    renameSync,
    rmSync,
    unlinkSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const executable = process.env.PI_STAGE_GUARD_GIT ?? "git";

function invoke(args: string[], env: NodeJS.ProcessEnv, input?: string) {
    const result = spawnSync(executable, args, { env, input, maxBuffer: Infinity });
    if (result.error) throw result.error;
    if (result.status !== 0) {
        throw new Error(result.stderr.toString().trim() || "Git failed: " + (result.signal ?? result.status));
    }
    return result.stdout;
}

export function records(buffer: Buffer) {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer).split("\0").filter(Boolean);
}

function output(buffer: Buffer) {
    return buffer.toString().replace(/\n$/, "");
}

export function repository(options: string[] = [], env = process.env) {
    const query = (...args: string[]) => output(invoke([...options, "rev-parse", ...args], env));
    const root = query("--show-toplevel");
    const cwd = resolve(root, query("--show-prefix"));
    const base = [...options, "-C", root, "--git-dir=" + query("--absolute-git-dir"), "--work-tree=" + root];
    const git = (args: string[], input?: string) => invoke([...base, ...args], env, input);
    return { root, cwd, git, index: query("--path-format=absolute", "--git-path", "index") };
}

export type Repository = ReturnType<typeof repository>;

function copyIndex(from: string, to: string) {
    if (!existsSync(from)) {
        if (existsSync(to)) unlinkSync(to);
        return Buffer.alloc(0);
    }
    // Git uses the index timestamp to decide when matching stat data still requires a content check.
    cpSync(from, to, { preserveTimestamps: true });
    return readFileSync(to);
}

function head(repo: Repository) {
    return output(repo.git(["rev-parse", "--revs-only", "HEAD"]));
}

const lockWaitMs = 1000;
const lockPollMs = 10;

async function acquire(index: string, lock: string) {
    const deadline = Date.now() + lockWaitMs;
    for (;;) {
        try {
            linkSync(index, lock);
            return;
        } catch (error) {
            if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
            if (Date.now() >= deadline) {
                throw new Error("Git's index is busy. Wait for the other Git operation to finish and retry.", {
                    cause: error,
                });
            }
            await delay(lockPollMs);
        }
    }
}

// Hold Git's lock only for the comparison and atomic rename, never during linting.
async function publish(repo: Repository, candidate: string, original: Buffer, revision: string) {
    const lock = repo.index + ".lock";
    await acquire(candidate, lock);
    let published = false;
    try {
        if (head(repo) !== revision) throw new Error("HEAD changed during checks. Review git status and retry.");
        const latest = existsSync(repo.index) ? readFileSync(repo.index) : Buffer.alloc(0);
        if (!latest.equals(original)) return false;
        renameSync(lock, repo.index);
        published = true;
        return true;
    } finally {
        if (!published) unlinkSync(lock);
    }
}

function entries(repo: Repository, paths: string[]) {
    return repo.git(["ls-files", "--stage", "-z", "--", ...paths]);
}

// Both add and update-index can remove an ancestor file not matched by a child pathspec.
function checkAncestors(repo: Repository, paths: string[]) {
    const deleted = new Set<string>();
    const parents = new Set<string>();
    for (const path of paths) {
        for (let dir = dirname(path); dir !== "."; dir = dirname(dir)) parents.add(dir);
    }
    if (!parents.size) return deleted;
    const staged = records(repo.git(["diff", "--cached", "--no-renames", "--name-status", "-z", "--", ...parents]));
    for (let i = 0; i < staged.length; i += 2) {
        const path = staged[i + 1];
        if (!parents.has(path)) continue;
        if (staged[i] !== "D") {
            throw new Error("The index has a conflicting change at " + path + ". Review git diff --cached.");
        }
        deleted.add(path);
    }
    return deleted;
}

// Replay only the requested index entries. Another git add would read later edits from disk.
function replay(candidate: Repository, paths: string[], before: Buffer, checked: Buffer, deleted: Set<string>) {
    const stillDeleted = checkAncestors(candidate, paths);
    if ([...deleted].some((path) => !stillDeleted.has(path)) || !entries(candidate, paths).equals(before)) {
        throw new Error("The index changed for the requested paths. Review git diff --cached and retry.");
    }
    const removed = new Set<string>();
    for (const record of records(before)) {
        const [header] = record.split("\t", 1);
        const oid = header.split(" ")[1];
        removed.add("0 " + "0".repeat(oid.length) + record.slice(header.length) + "\0");
    }
    candidate.git(["update-index", "-z", "--index-info"], [...removed].join("") + checked.toString());
}

export function canonicalPath(file: string) {
    return existsSync(file) ? realpathSync(file) : resolve(file);
}

function worktreePath(repo: Repository, arg: string) {
    const file = resolve(repo.cwd, arg);
    if (file === repo.root || file.startsWith(repo.root + "/")) return file;
    // Translate only the checkout alias. Git must see and reject symlinks below it.
    let prefix = "";
    for (const part of file.split("/").slice(1, -1)) {
        prefix += "/" + part;
        if (canonicalPath(prefix) === repo.root) return join(repo.root, relative(prefix, file));
    }
    throw new Error("Path outside this worktree: " + arg);
}

function explicitPaths(repo: Repository, args: string[]) {
    const paths = [];
    let literal = false;
    for (const arg of args) {
        if (!literal && arg === "--") {
            literal = true;
            continue;
        }
        if (!literal && arg.startsWith("-")) throw new Error("unsupported git add option: " + arg);
        const file = worktreePath(repo, arg);
        if (!arg || file === repo.root || file === repo.cwd || repo.cwd.startsWith(file + "/")) {
            throw new Error("Stage explicit files or subdirectories, not the current directory or its parents.");
        }
        paths.push(relative(repo.root, file));
    }
    if (!paths.length) throw new Error("Expected git add -- <paths>.");
    return paths;
}

type Check = (candidate: Repository, paths: string[]) => Promise<number>;

export async function guardedAdd(options: string[], args: string[], check: Check) {
    const env = { ...process.env };
    delete env.GIT_INDEX_FILE;
    const repo = repository(options, env);
    if (process.env.GIT_INDEX_FILE && canonicalPath(repo.index) !== canonicalPath(repository(options).index)) {
        const result = spawnSync(executable, [...options, "add", ...args], { stdio: "inherit" });
        if (result.error) throw result.error;
        return result.status ?? 2;
    }
    const paths = explicitPaths(repo, args);
    const revision = head(repo);
    const temp = mkdtempSync(join(dirname(repo.index), "stage-guard-"));
    try {
        const index = join(temp, "index");
        let original = copyIndex(repo.index, index);
        const candidate = repository([...options, "--literal-pathspecs"], { ...env, GIT_INDEX_FILE: index });
        const deleted = checkAncestors(candidate, paths);
        const staged = records(
            candidate.git(["diff", "--cached", "--diff-filter=u", "--name-only", "-z", "--", ...paths]),
        );
        if (staged.length) {
            throw new Error(
                "Requested paths already include staged changes:\n" + staged.join("\n") +
                    "\nReview git diff --cached. To replace the staged version, unstage with git reset -- <paths> first.",
            );
        }
        const before = entries(candidate, paths);
        candidate.git(["add", "--", ...paths]);
        const checked = entries(candidate, paths);
        let needsCheck = true;
        for (;;) {
            if (needsCheck) {
                const status = await check(candidate, paths);
                if (status !== 0) return status;
            }
            if (await publish(repo, index, original, revision)) return 0;
            const previous = entries(candidate, []);
            original = copyIndex(repo.index, index);
            replay(candidate, paths, before, checked, deleted);
            needsCheck = !entries(candidate, []).equals(previous);
        }
    } finally {
        rmSync(temp, { recursive: true, force: true });
    }
}

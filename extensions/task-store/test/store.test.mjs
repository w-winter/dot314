import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { promisify } from "node:util";

import { parseSearch } from "../records.ts";
import { resolveProjectRoot } from "../sources.ts";
import { Store, writeExport } from "../store.ts";

const origin = (sessionId = "origin-session") => ({ sessionId, sessionPath: `/sessions/${sessionId}.jsonl`, capturePoint: "ba5eba11" });
const cwd = "/work/alpha";
const ids = page => page.items.map(item => item.id);

function profile(t) {
    const dir = mkdtempSync(join(tmpdir(), "task-store-"));
    const path = join(dir, "tasks.sqlite");
    const stores = [];
    t.after(() => {
        for (const store of stores) store.close();
        rmSync(dir, { recursive: true, force: true });
    });
    return {
        dir, path,
        open() {
            const store = new Store(path);
            stores.push(store);
            return store;
        },
    };
}

test("a task survives reopening with its sources and 0600 permissions", t => {
    const { dir, path, open } = profile(t);
    const first = open();
    const refs = [
        { kind: "session", sessionId: "origin-session", entryId: "ba5eba11", note: "Original request" },
        { kind: "file", path: "/work/alpha/docs/plan.md", revision: "514dabf" },
        { kind: "external", target: "ISSUE-412" },
    ];
    const created = first.create({ title: "  Compare\n cache reads ", body: "# Why\n\nLater.", tags: ["cache", "cache"], refs }, origin(), cwd);
    assert.deepEqual([created.id, created.revision, created.status, created.pinnedSessions], ["T1", 1, "open", []]);
    for (const file of readdirSync(dir)) assert.equal(statSync(join(dir, file)).mode & 0o077, 0, file);
    first.close();

    chmodSync(path, 0o644);
    const task = open().get("T1");
    for (const file of readdirSync(dir)) assert.equal(statSync(join(dir, file)).mode & 0o077, 0, file);
    assert.deepEqual(task, created);
    assert.equal(task.title, "Compare cache reads");
    assert.deepEqual(task.tags, ["cache"]);
    assert.deepEqual(task.refs, refs);
    assert.deepEqual(task.origin, origin());
});

test("opening a shared store restores 0600 permissions on existing SQLite sidecars", t => {
    const { path, open } = profile(t);
    const first = open();
    const { id } = first.create({ title: "Shared" }, origin(), cwd);
    const files = [path + "-wal", path + "-shm"];
    for (const file of files) chmodSync(file, 0o644);

    const second = open();
    for (const file of files) assert.equal(statSync(file).mode & 0o077, 0, file);
    second.update(id, 1, { body: "New text" });
    assert.equal(first.get(id).body, "New text");
});

test("a sidecar symlink cannot change another file's permissions", t => {
    const { path, dir, open } = profile(t);
    const other = join(dir, "unrelated");
    writeFileSync(other, "unrelated");
    chmodSync(other, 0o640);
    symlinkSync(other, path + "-shm");
    assert.throws(open, { code: "storage" });
    assert.equal(statSync(other).mode & 0o777, 0o640);
});

test("rejects blank titles, empty or comma tags, and relative file links without saving anything", t => {
    const store = profile(t).open();
    for (const draft of [
        { title: " \n " }, { title: "ok", tags: ["  "] }, { title: "ok", tags: ["a,b"] },
        { title: "ok", refs: [{ kind: "file", path: "docs/plan.md" }] },
    ]) {
        assert.throws(() => store.create(draft, origin(), cwd), { code: "invalid" });
    }
    assert.deepEqual(ids(store.find({})), []);

    // Long titles and multi-word tags are accepted and stored without truncation.
    const longTitle = "x".repeat(250);
    const saved = store.create({ title: longTitle, tags: ["needs approval", "needs  approval"] }, origin(), cwd);
    assert.equal(saved.title, longTitle);
    assert.deepEqual(saved.tags, ["needs approval"]);
});

test("an edit changes only the supplied fields, and a stale edit changes nothing", t => {
    const { open } = profile(t);
    const [mine, theirs] = [open(), open()];
    const refs = [{ kind: "external", target: "ISSUE-1" }];
    const { id } = mine.create({ title: "Shared", body: "aardvark", tags: ["one"], refs }, origin(), cwd);

    const saved = mine.update(id, 1, { body: "buffalo" });
    assert.equal(saved.outcome, "updated");
    assert.equal(saved.task.revision, 2);
    assert.deepEqual([saved.task.title, saved.task.tags, saved.task.refs, saved.task.origin], ["Shared", ["one"], refs, origin()]);
    assert.deepEqual(theirs.update(id, 1, { body: "cheetah", status: "done" }), { outcome: "conflict", id, revision: 2 });

    assert.deepEqual(theirs.get(id), saved.task);
    assert.deepEqual(ids(theirs.find({ query: "aardvark" })), []);
    assert.deepEqual(ids(theirs.find({ query: "cheetah" })), []);
    assert.deepEqual(ids(theirs.find({ query: "buffalo" })), [id]);
    assert.throws(() => mine.update(id, 2, {}), { code: "invalid" });
});

test("a failed write rolls back, and lock contention is reported separately from storage failure", t => {
    const { path, open } = profile(t);
    const store = open();
    const { id } = store.create({ title: "Stable", body: "before" }, origin(), cwd);
    const other = new DatabaseSync(path);
    t.after(() => other.close());

    other.exec("CREATE TRIGGER broken BEFORE INSERT ON refs BEGIN SELECT RAISE(ABORT, 'broken'); END");
    const change = { title: "Changed", body: "after", refs: [{ kind: "external", target: "ISSUE-2" }] };
    assert.throws(() => store.update(id, 1, change), { code: "storage" });
    assert.deepEqual([store.get(id).title, store.get(id).revision], ["Stable", 1]);
    assert.deepEqual(ids(store.find({ query: "after" })), []);
    other.exec("DROP TRIGGER broken; BEGIN IMMEDIATE");
    assert.throws(() => store.update(id, 1, change), { code: "busy" });
    other.exec("ROLLBACK");
    assert.equal(store.update(id, 1, change).task.revision, 2);
});

test("processes that open an untouched profile together all keep their tasks", async t => {
    const { path, open } = profile(t);
    const script = `
        import { Store } from ${JSON.stringify(new URL("../store.ts", import.meta.url).href)};
        const store = new Store(process.argv[1]);
        for (let i = 0; i < 5; i++) store.create({ title: process.argv[2] + " " + i }, { sessionId: process.argv[2], sessionPath: null, capturePoint: null }, "/work");
        store.close();`;
    const names = Array.from({ length: 8 }, (_, i) => "process-" + i);
    await Promise.all(names.map(name => promisify(execFile)(process.execPath, ["--input-type=module", "-e", script, path, name])));
    const titles = open().find({}).items.map(item => item.title);
    assert.deepEqual(titles.toSorted(), names.flatMap(name => [0, 1, 2, 3, 4].map(i => name + " " + i)));
});

test("per-session pins are independent, idempotent, and do not bump content revision", t => {
    const store = profile(t).open();
    const created = store.create({ title: "Pinned later", body: "v1" }, origin("s-1"), cwd);
    assert.deepEqual(created.pinnedSessions, []);
    assert.deepEqual(store.pinnedWork("s-1"), []);

    const pinnedA = store.pin(created.id, "s-1");
    const pinnedAgain = store.pin(created.id, "s-1");
    const pinnedB = store.pin(created.id, "s-2");
    assert.equal(pinnedA.revision, 1);
    assert.equal(pinnedAgain.revision, 1);
    assert.equal(pinnedB.revision, 1);
    assert.deepEqual(pinnedB.pinnedSessions, ["s-1", "s-2"]);
    assert.deepEqual(store.pinnedWork("s-1"), [{ id: created.id, title: "Pinned later" }]);
    assert.deepEqual(store.pinnedWork("s-2"), [{ id: created.id, title: "Pinned later" }]);

    // Content update at revision 1 still succeeds cleanly after pins changed.
    const edited = store.update(created.id, 1, { body: "v2" });
    assert.equal(edited.outcome, "updated");
    assert.equal(edited.task.revision, 2);
    assert.deepEqual(edited.task.pinnedSessions, ["s-1", "s-2"]);

    // Closing hides the task from pinnedWork and refuses new pins, while unpin still works.
    store.update(created.id, 2, { status: "done" });
    assert.deepEqual(store.pinnedWork("s-1"), []);
    assert.throws(() => store.pin(created.id, "s-3"), { code: "invalid" });
    const unpinned = store.unpin(created.id, "s-2");
    assert.equal(unpinned.revision, 3);
    assert.deepEqual(unpinned.pinnedSessions, ["s-1"]);

    // Reopening brings back remaining pins; create with pin: true pins immediately.
    store.update(created.id, 3, { status: "open" });
    assert.deepEqual(store.pinnedWork("s-1"), [{ id: created.id, title: "Pinned later" }]);
    assert.deepEqual(store.pinnedWork("s-2"), []);

    const immediate = store.create({ title: "Active now" }, origin("s-3"), cwd, { pin: true });
    assert.deepEqual(immediate.pinnedSessions, ["s-3"]);
    assert.deepEqual(store.pinnedWork("s-3"), [{ id: immediate.id, title: "Active now" }]);
});

test("project scoping resolves git repos, subfolders, worktrees, and non-git parent folders", t => {
    const { dir, open } = profile(t);
    const store = open();
    const orgDir = join(dir, "org-repos");
    const repoA = join(orgDir, "repo-a");
    const repoASub = join(repoA, "packages", "api");
    const repoB = join(orgDir, "repo-b");
    const worktreeA = join(dir, "worktrees", "repo-a-fix");
    const personal = join(dir, "personal", "other");
    for (const folder of [repoASub, repoB, personal, join(dir, "worktrees")]) mkdirSync(folder, { recursive: true });

    const git = (repo, args) => execFileSync("git", args, {
        cwd: repo,
        env: { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" },
        stdio: "ignore",
    });
    for (const repo of [repoA, repoB, personal]) {
        git(repo, ["init", "-q"]);
        writeFileSync(join(repo, "README.md"), "hi\n");
        git(repo, ["add", "README.md"]);
        git(repo, ["commit", "-q", "-m", "init"]);
    }
    git(repoA, ["worktree", "add", "-q", "-b", "fix", worktreeA]);

    const tOrg = store.create({ title: "Org level" }, origin("s-org"), orgDir).id;
    const tA = store.create({ title: "Repo A root" }, origin("s-a"), repoA).id;
    const tASub = store.create({ title: "Repo A subfolder" }, origin("s-sub"), repoASub).id;
    const tAWt = store.create({ title: "Repo A worktree" }, origin("s-wt"), worktreeA).id;
    const tB = store.create({ title: "Repo B" }, origin("s-b"), repoB).id;
    const tPersonal = store.create({ title: "Personal" }, origin("s-p"), personal).id;
    store.pin(tPersonal, "s-a");

    const scoped = (fromDir, sessionId = "fresh-session") =>
        ids(store.find({}, { scope: { root: resolveProjectRoot(fromDir), sessionId } })).toSorted();

    // Inside repo A (root, subfolder, or out-of-tree worktree): sees repo A only, never parent orgDir or repo B.
    assert.deepEqual(scoped(repoA), [tA, tASub, tAWt].toSorted());
    assert.deepEqual(scoped(repoASub), [tA, tASub, tAWt].toSorted());
    assert.deepEqual(scoped(worktreeA), [tA, tASub, tAWt].toSorted());
    // A task pinned to this session is also included even from another repo.
    assert.deepEqual(scoped(repoA, "s-a"), [tA, tASub, tAWt, tPersonal].toSorted());
    // Inside repo B: sees only repo B.
    assert.deepEqual(scoped(repoB), [tB]);
    // Inside non-git parent orgDir: rolls up orgDir + child repos + out-of-tree worktrees of child repos, not personal.
    assert.deepEqual(scoped(orgDir), [tOrg, tA, tASub, tAWt, tB].toSorted());
    // Unscoped find sees every project.
    assert.deepEqual(ids(store.find({})).toSorted(), [tOrg, tA, tASub, tAWt, tB, tPersonal].toSorted());

    // Unreadable Git metadata is an error, never a reason to file or search under a different directory.
    const commondir = join(repoA, ".git", "worktrees", "repo-a-fix", "commondir");
    chmodSync(commondir, 0o000);
    try {
        assert.throws(() => resolveProjectRoot(worktreeA), { code: "storage", message: /commondir could not be read/ });
        assert.throws(() => store.create({ title: "Misfiled" }, origin("s-wt"), worktreeA), { code: "storage" });
    } finally {
        chmodSync(commondir, 0o644);
    }
    assert.equal(store.find({ query: "Misfiled" }).items.length, 0);
    // An empty commondir is malformed, not absent.
    const common = readFileSync(commondir, "utf8");
    writeFileSync(commondir, "\n");
    try {
        assert.throws(() => resolveProjectRoot(worktreeA), { code: "storage", message: /commondir is empty/ });
    } finally {
        writeFileSync(commondir, common);
    }
});

test("browse returns open tasks plus recent closed tasks and counts by default", t => {
    const store = profile(t).open();
    const openIds = [1, 2].map(i => store.create({ title: "Open " + i }, origin(), cwd).id);
    const closedIds = [];
    for (let i = 1; i <= 12; i++) {
        const { id } = store.create({ title: "Closed " + i }, origin(), cwd);
        store.update(id, 1, { status: i % 2 === 0 ? "dropped" : "done" });
        closedIds.push(id);
    }

    const def = store.browse({});
    assert.deepEqual([def.openCount, def.closedCount, def.mode], [2, 12, "default"]);
    assert.deepEqual(def.open.map(i => i.id), openIds.toReversed());
    assert.equal(def.closed.length, 10);
    assert.deepEqual(def.closed.map(i => i.id), closedIds.slice(-10).toReversed());

    const openOnly = store.browse({ status: "open" });
    assert.deepEqual([openOnly.open.length, openOnly.closed.length, openOnly.closedCount], [2, 0, 12]);
    const closedOnly = store.browse({ status: "closed" });
    assert.deepEqual([closedOnly.open.length, closedOnly.closed.length, closedOnly.openCount], [0, 12, 2]);
    const doneOnly = store.browse({ status: "done" });
    assert.equal(doneOnly.closed.length, 6);
    const all = store.browse({ status: "all" });
    assert.deepEqual([all.open.length, all.closed.length], [2, 12]);
    // A search lists every matching closed task, not only the recent ones.
    assert.deepEqual(store.browse(parseSearch("Closed")).closed.map(i => i.id), closedIds.toReversed());
});

test("search treats text literally and filters by status, tag, project and session", t => {
    const store = profile(t).open();
    const ticket = store.create({ title: "Fix login", tags: ["Auth", "needs approval"], refs: [{ kind: "external", target: "ISSUE-412" }] }, origin("s-1"), cwd).id;
    const nearby = store.create({ title: "412 OR nothing", body: "ISSUE" }, origin("s-2"), "/work/beta").id;
    const closed = store.create({ title: "Old login work" }, origin("s-3"), cwd).id;
    store.update(closed, 1, { status: "dropped" });
    store.pin(nearby, "pinned-99");
    const search = text => ids(store.find(parseSearch(text)));

    assert.deepEqual(search("ISSUE-412"), [ticket]);
    assert.deepEqual(search("issue-41"), [ticket]);
    assert.deepEqual(search("412 OR"), [nearby]);
    assert.deepEqual(search(""), [nearby, ticket]);
    assert.deepEqual(search("login status:all"), [closed, ticket]);
    assert.deepEqual(search("status:dropped"), [closed]);
    assert.deepEqual(search("status:closed"), [closed]);
    assert.deepEqual(search("tag:auth"), [ticket]);
    assert.deepEqual(search('tag:"needs approval"'), [ticket]);
    assert.deepEqual(search('project:"/work/beta"'), [nearby]);
    assert.deepEqual(search("session:s-2"), [nearby]);
    assert.deepEqual(search("session:pinned-9"), [nearby]);
    for (const text of ['"', "'", "*", "NEAR(", "title:login", "a AND", "--", "%", "^x", "{a}", "\0"]) search(text);
    assert.throws(() => search("status:finished"), { code: "invalid" });
});

test("cursor pagination walks tasks once each, newest change first", t => {
    const store = profile(t).open();
    const made = Array.from({ length: 7 }, (_, i) => store.create({ title: "Task " + i }, origin(), cwd).id);
    const seen = [];
    let cursor;
    do {
        const page = store.find({}, { page: { limit: 3, cursor } });
        assert.ok(page.items.length <= 3);
        seen.push(...ids(page));
        cursor = page.nextCursor;
    } while (cursor);
    assert.deepEqual(seen, made.toReversed());
    assert.throws(() => store.find({}, { page: { limit: 3, cursor: "nonsense" } }), { code: "invalid" });
});

test("the export holds every task, source, and pin, and never replaces a file", t => {
    const { dir, open } = profile(t);
    const store = open();
    const refs = [{ kind: "file", path: "/work/plan.md", note: "Approved" }];
    const { id } = store.create({ title: "Finished", body: "Ünïcode 🐟", refs }, origin(), cwd, { pin: true });
    store.update(id, 1, { status: "done" });
    store.create({ title: "Open" }, origin(), cwd);

    const target = join(dir, "backup.json");
    writeExport(target, store.exportJson());
    const { format, version, items } = JSON.parse(readFileSync(target, "utf8"));
    assert.deepEqual([format, version], ["pi-task-store", 1]);
    assert.deepEqual(items, [store.get(id), store.get("T2")]);
    assert.equal(statSync(target).mode & 0o077, 0);

    writeFileSync(target, "precious");
    assert.throws(() => writeExport(target, store.exportJson()), { code: "invalid" });
    assert.equal(readFileSync(target, "utf8"), "precious");
    assert.deepEqual(readdirSync(dir).filter(name => !name.startsWith("tasks.sqlite")), ["backup.json"]);
});

test("refuses a database it does not understand and leaves it alone", t => {
    for (const setup of [
        "CREATE TABLE notes(x); INSERT INTO notes VALUES (1)",
        "CREATE TABLE notes(x); INSERT INTO notes VALUES (1); PRAGMA user_version = 1",
        "CREATE TABLE items(x); CREATE TABLE refs(x); CREATE TABLE items_fts(x); PRAGMA user_version = 1",
        "PRAGMA application_id = 54321",
        "PRAGMA user_version = 99",
    ]) {
        const { path, open } = profile(t);
        const db = new DatabaseSync(path);
        db.exec(setup);
        db.close();
        chmodSync(path, 0o640);
        const before = readFileSync(path);
        assert.throws(open, { code: "incompatible" });
        assert.ok(readFileSync(path).equals(before));
        assert.equal(statSync(path).mode & 0o777, 0o640);
        assert.ok(!existsSync(path + "-wal"));
    }
});

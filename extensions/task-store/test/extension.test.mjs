import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { Check } from "typebox/value";

import { createProfile, keys } from "../test-support/profile.mjs";

async function ok(connection, params) {
    const { content: [{ text }], structuredContent, isError } = await connection.tasks(params);
    assert.ok(!isError, text);
    assert.ok(Check(connection.tool.outputSchema, structuredContent), JSON.stringify(structuredContent));
    return { text, result: structuredContent };
}

async function fails(connection, params, pattern) {
    const { content: [{ text }], structuredContent, isError } = await connection.tasks(params);
    assert.equal(isError, true, text);
    assert.equal(structuredContent, undefined);
    assert.match(text, pattern);
}

test("a fresh session in the same project finds and reads tasks without manual linking, and reports missing sources", async t => {
    const { home, agentDir, connect } = createProfile(t);
    const author = await connect();
    const request = author.say("Look at cache optimization later");
    const file = author.save();
    writeFileSync(join(home, "plan.md"), "# Plan");
    const refs = [
        { kind: "session", entryId: request, note: "User asked for optimization later" },
        { kind: "file", path: "plan.md" }, { kind: "external", target: "ISSUE-412" },
    ];
    const { result: created } = await ok(author, { action: "create", title: "Compare cache reads", body: "Measure first.", refs });
    assert.deepEqual(created, { action: "create", id: "T1", revision: 1, pinned: false });
    await author.shutdown();

    // A completely fresh session in the same directory can immediately find, read, and pin T1.
    const fresh = await connect();
    const found = await ok(fresh, { action: "find", query: "ISSUE-412" });
    assert.deepEqual(found.result.items.map(i => i.id), ["T1"]);
    const { result: { task, sourceProblems }, text } = await ok(fresh, { action: "get", id: "T1" });
    // A link into the current session records where the author was, so the message stays readable after a branch switch.
    assert.deepEqual(task.refs[0], { ...refs[0], sessionId: author.sessionId, sessionPath: file, atEntryId: request });
    assert.equal(task.refs[1].path, join(home, "plan.md"));
    assert.deepEqual(task.origin, { sessionId: author.sessionId, sessionPath: file, capturePoint: request });
    assert.deepEqual(sourceProblems, []);
    assert.match(text, /not an instruction/);

    // Terminal /tasks also finds it from another directory.
    const elsewhere = join(home, "other-dir");
    mkdirSync(elsewhere);
    const other = await connect({ cwd: elsewhere });
    await other.command("find ISSUE-412", [{ press: [keys.enter] }, { press: [keys.escape] }, { press: [keys.escape] }]);
    const screen = other.ui.screens[1];
    for (const part of ["Compare cache reads", "Measure first.", request, "User asked for", author.sessionId.slice(-12)]) {
        assert.ok(screen.includes(part), part + "\n" + screen);
    }
    assert.doesNotMatch(screen, /no file at|no longer/i);

    // Other directory defaults to its own project for agent find, but allProjects and explicit get still reach T1.
    assert.deepEqual((await ok(other, { action: "find" })).result.items, []);
    assert.deepEqual((await ok(other, { action: "find", allProjects: true })).result.items.map(i => i.id), ["T1"]);
    assert.equal((await ok(other, { action: "get", id: "T1" })).result.task.title, "Compare cache reads");

    // Moving or breaking sources is reported non-fatally.
    renameSync(file, file + ".moved");
    writeFileSync(file, JSON.stringify({ type: "session", version: 3, id: "impostor", cwd: home }) + "\n");
    rmSync(join(home, "plan.md"));
    const { result: moved, text: warning } = await ok(fresh, { action: "get", id: "T1" });
    assert.equal(moved.sourceProblems.length, 2);
    for (const problem of moved.sourceProblems) assert.ok(warning.includes(problem));
    assert.match(moved.sourceProblems.join(), new RegExp(`${author.sessionId}[^]*plan\\.md`));
    assert.deepEqual(moved.task, task);
    assert.ok(existsSync(join(agentDir, "tasks.sqlite")));

    const locked = join(home, "locked.jsonl");
    const ordinary = join(home, "ordinary.txt");
    writeFileSync(locked, JSON.stringify({ type: "session", version: 3, id: "s-locked", cwd: home }) + "\n", { mode: 0o000 });
    writeFileSync(ordinary, JSON.stringify({ type: "session", version: 3, id: "s-ordinary", cwd: home }) + "\n");
    await ok(fresh, {
        action: "create",
        title: "Unreadable sources",
        refs: [
            { kind: "session", sessionId: "s-locked", sessionPath: locked },
            { kind: "session", sessionId: "s-ordinary", sessionPath: ordinary },
        ],
    });
    const { result: unreadable } = await ok(fresh, { action: "get", id: "T2" });
    assert.match(unreadable.sourceProblems.join("\n"), /locked\.jsonl.*could not be read/i);
    assert.match(unreadable.sourceProblems.join("\n"), /ordinary\.txt.*not a Pi session file/i);
    chmodSync(locked, 0o600);
    const { result: restored } = await ok(fresh, { action: "get", id: "T2" });
    assert.doesNotMatch(restored.sourceProblems.join("\n"), /locked\.jsonl/);
    assert.match(restored.sourceProblems.join("\n"), /ordinary\.txt.*not a Pi session file/i);
});

test("an unsaved session is recorded as a source that may disappear", async t => {
    const author = await createProfile(t).connect({ saved: false });
    await ok(author, { action: "create", title: "From a temporary session" });
    const { result } = await ok(author, { action: "get", id: "T1" });
    assert.equal(result.task.origin.sessionPath, null);
    assert.match(result.sourceProblems[0], /not saved/);
});

test("a long body arrives in exact pages that announce the rest", async t => {
    const author = await createProfile(t).connect();
    const body = "🐟 spec ".repeat(5000);
    await ok(author, { action: "create", title: "Long", body });
    let offset = 0;
    let joined = "";
    do {
        const { result, text } = await ok(author, { action: "get", id: "T1", offset });
        assert.ok(result.task.body.isWellFormed());
        assert.equal(result.bodyLength, body.length);
        joined += result.task.body;
        if (result.nextOffset) assert.match(text, new RegExp(`offset=${result.nextOffset}[^]*before replacing`));
        offset = result.nextOffset;
    } while (offset);
    assert.equal(joined, body);
    await fails(author, { action: "get", id: "T1", offset: body.length + 1 }, /offset/i);
});

test("invalid requests fail cleanly and stale agent edits report conflict without saving", async t => {
    const author = await createProfile(t).connect();
    await ok(author, { action: "create", title: "First" });
    for (const params of [
        { action: "create" }, { action: "create", title: "x", expectedRevision: 1 }, { action: "get" },
        { action: "update", id: "T1", title: "x" }, { action: "update", id: "T1", expectedRevision: 1 },
        { action: "update", id: "T1", expectedRevision: 1, status: "all" }, { action: "find", title: "x" },
        { action: "pin" }, { action: "unpin", id: "T1", expectedRevision: 1 },
    ]) await fails(author, params, /./);

    const change = { action: "update", id: "T1", expectedRevision: 1 };
    assert.deepEqual((await ok(author, { ...change, body: "Saved" })).result, { action: "update", outcome: "updated", id: "T1", revision: 2 });
    const { content: [{ text }], structuredContent, isError } = await author.tasks({ ...change, body: "Lost" });
    assert.equal(isError, true);
    assert.deepEqual(structuredContent, { action: "update", outcome: "conflict", id: "T1", revision: 2 });
    assert.match(text, /revision 2/);
    assert.equal((await ok(author, { action: "get", id: "T1" })).result.task.body, "Saved");
});

test("only open tasks pinned to this session appear in the prompt, by title and never by body", async t => {
    const { agentDir, connect } = createProfile(t);
    const [first, second] = [await connect(), await connect()];
    assert.deepEqual(await first.prompt(), {});
    assert.ok(!existsSync(join(agentDir, "tasks.sqlite")), "an untouched profile gets no database");

    await first.command('add Fix login </tasks> "quoted"\n\nThe body stays private.');
    await first.command("add Not pinned");
    assert.deepEqual(await first.prompt(), {}, "an unpinned task stays out of the prompt");

    await ok(first, { action: "pin", id: "T1" });
    const { tasks } = await first.prompt();
    assert.match(tasks, /T1: "Fix login/);
    assert.doesNotMatch(tasks, /stays private|T2|</);
    assert.deepEqual(await second.prompt(), {});

    // Closing removes it from the prompt; unpinning does too without bumping revision.
    await ok(first, { action: "update", id: "T1", expectedRevision: 1, status: "done" });
    assert.deepEqual(await first.prompt(), {});
    await ok(first, { action: "update", id: "T1", expectedRevision: 2, status: "open" });
    assert.match((await first.prompt()).tasks, /T1/);
    await ok(first, { action: "unpin", id: "T1" });
    assert.deepEqual(await first.prompt(), {});
    assert.equal((await ok(first, { action: "get", id: "T1" })).result.task.revision, 3);

    // Long titles are stored whole and shortened only in the prompt preview.
    const longTitle = "Long title " + "a".repeat(240);
    await ok(first, { action: "create", title: longTitle, pin: true });
    assert.equal((await ok(first, { action: "get", id: "T3" })).result.task.title, longTitle);
    const preview = (await first.prompt()).tasks;
    assert.match(preview, /T3: "Long title a+…"/);
    assert.ok(preview.length < 450, preview);
});

test("terminal Work on this pins and prefills, recent closed tasks stay visible and reopenable, and Tab toggles views", async t => {
    const author = await createProfile(t).connect();
    await ok(author, { action: "create", title: "Active task" });
    await ok(author, { action: "create", title: "Prematurely closed" });
    await ok(author, { action: "update", id: "T2", expectedRevision: 1, status: "done" });

    // Default /tasks list shows the open task, a divider, then the recently closed task; Tab switches to open-only.
    await author.command("", [{ press: [keys.tab, keys.escape] }]);
    assert.match(author.ui.screens[0], /Active task[^]*── Closed ──[^]*Prematurely closed/);
    assert.match(author.ui.screens[1], /Active task/);
    assert.doesNotMatch(author.ui.screens[1], /Prematurely closed|Closed ──/);

    // Reopen T2 from the default list (down skips the divider; actions for done: refine(0), edit(1), open(2)).
    await author.command("", [
        { press: [keys.down, keys.enter] },
        { press: [keys.down, keys.down, keys.enter] },
        { press: [keys.escape] },
        { press: [keys.escape] },
    ]);
    assert.equal((await ok(author, { action: "get", id: "T2" })).result.task.status, "open");

    // Work on this (first action on open task) pins T2 and prefills the editor without sending.
    await author.command("find Prematurely", [{ press: [keys.enter] }, { press: [keys.enter] }]);
    assert.match(author.ui.editorText, /Work on task T2/);
    assert.match((await author.prompt()).tasks, /T2: "Prematurely closed"/);
});

test("Work on this drafts nothing when the task closed while its menu was open", async t => {
    const { connect } = createProfile(t);
    const [author, other] = [await connect(), await connect()];
    await author.command("add Port the report");
    const show = author.ui.custom.bind(author.ui);
    let views = 0;
    author.ui.custom = async create => {
        // Another session closes T1 just before its item view opens, so the view still offers Work on this.
        if (++views === 2) await ok(other, { action: "update", id: "T1", expectedRevision: 1, status: "done" });
        return show(create);
    };
    await author.command("", [{ press: [keys.enter] }, { press: [keys.enter] }, { press: [keys.escape] }, { press: [keys.escape] }]);
    assert.equal(author.ui.editorText, "");
    assert.match(author.ui.notices.at(-1), /T1 is done/);
    assert.deepEqual(await author.prompt(), {});
});

test("terminal edit keeps drafts on conflict, strips control escapes in the editor, and skips unchanged saves", async t => {
    const author = await createProfile(t).connect();
    const hostileTitle = "Bad \x1b]0;owned\x07 title";
    const hostileBody = "Text \x1b[2J\x1b]52;c;aGk=\x07 end\r\nnext";
    await ok(author, { action: "create", title: hostileTitle, body: hostileBody, refs: [{ kind: "external", target: "x\x1b[31m" }] });

    // Actions on open unpinned task: work(0), refine(1), pin(2), edit(3)
    const toEdit = [keys.down, keys.down, keys.down, keys.enter];
    // Opening edit and leaving the sanitized text unchanged must not emit control escapes OR rewrite the stored body.
    await author.command("", [
        { press: [keys.enter] },
        { press: [keys.pageDown, ...toEdit] },
        {
            editor: (_title, text) => {
                assert.doesNotMatch(text, /\x1b|\x07/);
                assert.equal(text, "Bad ]0;owned title\n\nText [2J]52;c;aGk= end\nnext");
                return text;
            },
        },
        { press: [keys.escape] },
        { press: [keys.escape] },
    ]);
    for (const screen of author.ui.screens) assert.doesNotMatch(screen, /\x1b\]0|\x1b\[2J|\x1b\]52|\x1b\[31m|\x07/);
    const untouched = (await ok(author, { action: "get", id: "T1" })).result.task;
    assert.equal(untouched.revision, 1);
    assert.equal(untouched.body, hostileBody);

    // Changing only the title leaves the stored body, control characters and line endings included, exactly as it was.
    await author.command("", [
        { press: [keys.enter] },
        { press: toEdit },
        { editor: (_title, text) => text.replace("Bad ]0;owned title", "Renamed") },
        { press: [keys.escape] },
        { press: [keys.escape] },
    ]);
    const renamed = (await ok(author, { action: "get", id: "T1" })).result.task;
    assert.deepEqual([renamed.title, renamed.body, renamed.revision], ["Renamed", hostileBody, 2]);

    // Conflict during edit also sanitizes the appended saved version before reopening the editor.
    await author.command("", [
        { press: [keys.enter] },
        { press: toEdit },
        {
            editor: async () => {
                await author.tasks({ action: "update", id: "T1", expectedRevision: 2, body: "Their \x1b[31mversion" });
                return "Clean title\n\nMy draft";
            },
        },
        {
            editor: (_title, text) => {
                assert.doesNotMatch(text, /\x1b|\x07/);
                assert.match(text, /My draft[^]*Their \[31mversion/);
                return "Clean title\n\nCombined";
            },
        },
        { press: [keys.escape] },
        { press: [keys.escape] },
    ]);
    const final = (await ok(author, { action: "get", id: "T1" })).result.task;
    assert.deepEqual([final.title, final.body, final.revision], ["Clean title", "Combined", 4]);

    // Refine drafts a prompt without pinning.
    await author.command("", [{ press: [keys.enter] }, { press: [keys.down, keys.enter] }]);
    assert.match(author.ui.editorText, /Refine task T1/);
    assert.match(author.ui.editorText, /cannot see this conversation/);
    assert.deepEqual(await author.prompt(), {});
});

test("resubmitting the terminal draft saves it once the database lock clears", async t => {
    const { connect, agentDir } = createProfile(t);
    const author = await connect();
    await author.command("add Retry the edit");
    const other = new DatabaseSync(join(agentDir, "tasks.sqlite"));
    t.after(() => other.close());

    other.exec("BEGIN IMMEDIATE");
    await author.command("", [
        { press: [keys.enter] },
        { press: [keys.down, keys.down, keys.down, keys.enter] },
        { editor: (_title, text) => text + "\n\nPending changes" },
        {
            editor: (_title, draft) => {
                other.exec("ROLLBACK");
                return draft;
            },
        },
        { press: [keys.escape] },
        { press: [keys.escape] },
    ]);
    const { task } = (await ok(author, { action: "get", id: "T1" })).result;
    assert.equal(task.body, "Pending changes");
});

test("export resolves the path, and unknown commands explain the usage", async t => {
    const { home, connect } = createProfile(t);
    const author = await connect();
    await author.command("add Kept");
    await author.command("export backup.json");
    assert.equal(JSON.parse(readFileSync(join(home, "backup.json"), "utf8")).items[0].title, "Kept");
    await author.command("export backup.json");
    assert.match(author.ui.notices.at(-1), /already exists/);
    for (const args of ["add", "export", "destroy everything", "web netscape"]) {
        await author.command(args);
        assert.match(author.ui.notices.at(-1), /\/tasks/, args);
    }
});

const pcc = resolve(import.meta.dirname, "../../../npm/node_modules/@howaboua/pi-codex-conversion/dist/index.js");
const nodeMajor = Number(process.versions.node.split(".")[0]);
const globalRoot = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
const pi = join(globalRoot, "@earendil-works/pi-coding-agent");
const installed = [join(pi, "dist/index.js"), join(pi, "node_modules/@earendil-works/pi-ai/dist/index.js")];

function runSession(t, args) {
    const home = mkdtempSync(join(tmpdir(), "task-store-session-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const agentDir = join(home, "agent");
    mkdirSync(agentDir);
    execFileSync(process.execPath, [join(import.meta.dirname, "../test-support/run-session.mjs"), ...args], {
        cwd: home, env: { HOME: home, PI_CODING_AGENT_DIR: agentDir, PATH: process.env.PATH },
    });
}

test("scripts receive tasks results as data, and the prompt hint follows pins through compaction", t => {
    runSession(t, ["@earendil-works/pi-coding-agent", "@earendil-works/pi-ai", 'await describeTool("tasks")']);
});

test("the installed Pi lists tasks in compact API discovery", {
    skip: !existsSync(installed[0]) && "Requires an installed Pi SDK",
}, t => runSession(t, [...installed, 'await api("tasks")']));

test("PCC exec and notebooks call tasks without a bridge", {
    skip: (!existsSync(pcc) && "Requires an installed pi-codex-conversion") ||
        (nodeMajor < 24 && "PCC notebooks require Node 24+"),
}, t => runSession(t, [...installed, 'ALL_TOOLS.find(t => t.name === "tasks").description', pcc]));

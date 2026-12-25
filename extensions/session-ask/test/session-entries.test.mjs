import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { discoverAndLoadExtensions, SessionManager } from "@earendil-works/pi-coding-agent";
import { Check } from "typebox/value";

const entry = fileURLToPath(new URL("../index.ts", import.meta.url));
const { extensions, errors } = await discoverAndLoadExtensions([entry], tmpdir(), tmpdir());
assert.deepEqual(errors, []);
const read = extensions[0].tools.get("session_entries").definition;
const user = (session, content) => session.appendMessage({ role: "user", content, timestamp: Date.now() });

function invoke(sessionManager, entryId, options = {}) {
    const args = entryId === undefined ? options : { entryId, ...options };
    return read.execute("read", args, undefined, undefined, { sessionManager });
}

async function page(session, args) {
    const { content, structuredContent: result, isError } = await invoke(session, undefined, args);
    const output = content[0].text;
    assert.ok(!isError, output);
    assert.ok(Check(read.outputSchema, result));
    const limit = args.maxChars ?? 12000;
    assert.ok(output.length <= limit && JSON.stringify(result).length <= limit);
    if (result.nextCursor) assert.ok(output.includes(result.nextCursor));
    for (const row of result.entries) assert.ok(output.includes(row.entryId) && output.includes(row.text));
    return result;
}

test("reads the live branch, including retired revisions but not siblings or omissions", async () => {
    const session = SessionManager.inMemory();
    const old = user(session, "Initial deadline");
    const omitted = user(session, "Withdrawn instruction");
    const kept = user(session, "Recent request");
    session.appendCompaction("Checkpoint", kept, 100);
    session.appendContextEdit(old, { content: "Corrected deadline" });
    const leaf = session.appendContextEdit(omitted, null);
    session.branch(old);
    const sibling = user(session, "Superseded alternative");
    session.branch(leaf);

    const earlier = await invoke(session, old, { scope: "compacted" });
    assert.match(earlier.content[0].text, /Corrected deadline/);
    assert.doesNotMatch(earlier.content[0].text, /Initial deadline/);
    assert.equal((await invoke(session, kept, { scope: "compacted" })).isError, true);
    assert.equal((await invoke(session, omitted)).isError, true);
    assert.equal((await invoke(session, sibling)).isError, true);
    assert.match((await invoke(session, sibling, { scope: "all" })).content[0].text, /Superseded alternative/);
    const alternate = await invoke(session, old, { scope: "all", leafId: sibling });
    assert.match(alternate.content[0].text, /Initial deadline/);
    assert.doesNotMatch(alternate.content[0].text, /Corrected deadline/);
    assert.equal((await invoke(session, old, { scope: "all" })).isError, true);
});

test("reads a saved parent by ID without modifying the JSONL or dropping Unicode separators", async t => {
    const dir = await mkdtemp(join(tmpdir(), "session-entries-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, "parent.jsonl");
    const parent = SessionManager.inMemory();
    const id = user(parent, "left\u2028middle\u2029right");
    const stale = user(parent, "Off branch");
    parent.appendContextEdit(id, { content: "Revised request" });
    parent.appendContextEdit(stale, null);
    const kept = user(parent, "Kept");
    const atEntryId = parent.appendCompaction("Checkpoint", kept, 100);
    parent.appendContextEdit(id, { content: "Later correction" });
    parent.branch(id);
    parent.appendCustomMessageEntry("intercom", "Reviewed by finance", true);
    const source = [parent.getHeader(), ...parent.getEntries()].map(e => JSON.stringify(e)).join("\n");
    await writeFile(path, source);
    const child = SessionManager.inMemory(dir, { parentSession: path });
    const lineage = extensions[0].tools.get("session_lineage").definition;
    const ancestry = await lineage.execute("lineage", {}, undefined, undefined, { sessionManager: child });
    assert.deepEqual(ancestry.details.parents, [path]);
    const result = await invoke(child, id, { sessionPath: ancestry.details.parents[0] });
    assert.ok(result.content[0].text.includes("left\u2028middle\u2029right"));
    assert.equal((await invoke(child, stale, { sessionPath: path })).isError, true);
    const sourceAt = { sessionPath: path, atEntryId };
    const historical = await invoke(child, id, { ...sourceAt, scope: "compacted" });
    assert.match(historical.content[0].text, /Revised request/);
    assert.equal((await invoke(child, kept, { ...sourceAt, scope: "compacted" })).isError, true);
    assert.equal((await invoke(child, stale, sourceAt)).isError, true);
    for (const conflict of [{ atEntryId: "unknown" }, { scope: "all" }, { leafId: parent.getLeafId() }]) {
        assert.equal((await invoke(child, id, { ...sourceAt, ...conflict })).isError, true);
    }
    assert.equal(await readFile(path, "utf8"), source);
    await writeFile(path, JSON.stringify({ type: "session_meta", id: "codex" }));
    assert.equal((await invoke(child, id, { sessionPath: path })).isError, true);
});

test("exact reads reassemble tool arguments without splitting Unicode or duplicating nearby messages", async () => {
    const session = SessionManager.inMemory();
    const code = '"🌱\\\n'.repeat(1500) + "return 'evidence';";
    const entryId = session.appendMessage(fauxAssistantMessage(fauxToolCall("exec", { code })));
    user(session, "Don't duplicate this.");
    let offset = 0;
    let text = "";
    do {
        const { entries: [row], nextCursor } = await page(session, { entryId, offset, maxChars: 900 });
        assert.equal(row.entryId, entryId);
        assert.equal(row.offset, text.length);
        assert.equal(nextCursor, undefined);
        assert.ok(row.text.isWellFormed());
        text += row.text;
        offset = row.nextOffset;
    } while (offset !== undefined);
    assert.ok(text.endsWith(code));
    assert.equal((await invoke(session, entryId, { offset: text.length + 1 })).isError, true);
});

test("seek from an ID in either direction and filter before returning conversation text", async () => {
    const session = SessionManager.inMemory();
    const start = user(session, "Start");
    const proposal = session.appendMessage(fauxAssistantMessage([
        { type: "text", text: "B: separate pins" }, fauxToolCall("exec", { code: "hidden()" }),
    ]));
    session.appendMessage(fauxAssistantMessage(fauxToolCall("exec", { code: "tool only" })));
    const reply = user(session, "Option B");
    session.appendMessage({ role: "toolResult", toolName: "exec", toolCallId: "call", isError: false,
        content: [{ type: "text", text: "unrelated" }], timestamp: Date.now() });
    const args = { roles: ["user", "assistant"], includeToolCalls: false };
    const recent = await page(session, { ...args, fromEntryId: reply, limit: 2 });
    assert.deepEqual(recent.entries.map(e => e.text), ["Option B", "B: separate pins"]);
    const forward = await page(session, { ...args, fromEntryId: proposal, direction: "forward" });
    assert.deepEqual(forward.entries.map(e => e.entryId), [proposal, reply]);
    assert.deepEqual((await page(session, { entryId: proposal, includeToolCalls: false })).entries.map(e => e.text), ["B: separate pins"]);
    assert.deepEqual((await page(session, { ...args, query: "hidden" })).entries, []);

    session.branch(start);
    user(session, "Different branch");
    assert.equal((await invoke(session, undefined, { fromEntryId: reply })).isError, true);
    assert.deepEqual((await page(session, { ...args, fromEntryId: reply, limit: 2, cursor: recent.nextCursor })).entries.map(e => e.entryId), [start]);
});

test("search previews find late tool output, retain the original branch and reject mismatched cursors", async t => {
    const session = SessionManager.inMemory();
    const record = (toolName, text) => session.appendMessage({
        role: "toolResult", toolName, toolCallId: "call", isError: false, content: [{ type: "text", text }], timestamp: Date.now(),
    });
    const first = record("exec", "Older: [Pass]");
    const latest = record("exec", "🌐".repeat(30000) + "Latest: [PASS]" + "🌿".repeat(1000));
    record("bash", "Ignore [PASS]");
    const args = { query: "[pass]", roles: ["toolResult"], tool: "exec", limit: 1 };
    const result = await page(session, args);
    const [match] = result.entries;
    assert.equal(match.entryId, latest);
    assert.match(match.text, /Latest: \[PASS\]/);
    assert.ok(match.text.isWellFormed() && match.offset > 0 && match.nextOffset > match.offset);
    assert.ok(result.nextCursor);
    const cursor = result.nextCursor;
    session.appendContextEdit(first, null);
    record("exec", "Later [PASS]");
    const next = await page(session, { ...args, atEntryId: result.atEntryId, cursor });
    assert.deepEqual(next.entries.map(e => e.entryId), [first]);
    assert.equal(next.nextCursor, undefined);

    const ordered = await page(session, { roles: ["user", "toolResult"], limit: 1 });
    assert.ok(ordered.nextCursor);
    const reordered = await page(session, { roles: ["toolResult", "user"], limit: 1, cursor: ordered.nextCursor });
    assert.equal(reordered.entries.length, 1);

    const readBranch = t.mock.method(session, "getBranch");
    for (const bad of [{ cursor: "not-a-cursor" }, { cursor, query: "new" }, { cursor, atEntryId: first }]) {
        const failed = await invoke(session, undefined, { ...args, ...bad });
        assert.equal(failed.isError, true);
        assert.match(failed.content[0].text, /cursor/i);
    }
    assert.equal(readBranch.mock.callCount(), 0);
    const other = SessionManager.inMemory();
    const readOther = t.mock.method(other, "getBranch");
    const wrongSession = await invoke(other, undefined, { ...args, cursor });
    assert.equal(wrongSession.isError, true);
    assert.match(wrongSession.content[0].text, /Cursor does not match/);
    assert.equal(readOther.mock.callCount(), 0);
});

test("all-branch pages keep the same revisions when the file grows", async () => {
    const session = SessionManager.inMemory();
    const original = user(session, "original");
    const one = session.appendContextEdit(original, { content: "revision one" });
    session.branch(original);
    const two = session.appendContextEdit(original, { content: "revision two" });
    const options = { scope: "all", limit: 1 };
    const a = await page(session, options);
    session.appendContextEdit(original, { content: "later edit" });
    session.branch(one);
    user(session, "third");
    const b = await page(session, { ...options, cursor: a.nextCursor });
    assert.deepEqual([...a.entries, ...b.entries].map(e => [e.leafId, e.text]).sort(), [
        [one, "revision one"], [two, "revision two"],
    ].sort());
    assert.equal(b.nextCursor, undefined);
});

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
    parent.appendCustomMessageEntry("intercom", "Reviewed by foo", true);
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

test("keywords rank whole entries, page the frozen branch and locate real text in late tool results", async () => {
    const session = SessionManager.inMemory();
    const text = "🍃".repeat(900) + "\0" + "Café: canary tests, PASS. " + "extra ".repeat(120);
    const log = session.appendMessage({ role: "toolResult", toolName: "exec", toolCallId: "c1", isError: false,
        content: [{ type: "text", text }], timestamp: Date.now() });
    const short = user(session, "Café canary passed");
    user(session, "Café: no successful canary");
    const args = { keywords: '"cafe canary" pass*', limit: 1 };
    const first = await page(session, args);
    assert.equal(first.entries[0].entryId, short);
    assert.ok(first.nextCursor);
    session.appendContextEdit(log, null);
    user(session, "Café canary PASS");
    const last = await page(session, { ...args, cursor: first.nextCursor });
    assert.equal(last.nextCursor, undefined);
    const [hit] = last.entries;
    assert.equal(hit.entryId, log);
    assert.ok(hit.text.includes("Café: canary") && hit.text.isWellFormed());
    assert.ok(hit.offset > 0 && hit.nextOffset > hit.offset);
    const exact = await page(session, { atEntryId: first.atEntryId, entryId: log, offset: hit.offset });
    assert.ok(exact.entries[0].text.startsWith(hit.text));
    assert.deepEqual((await page(session, { keywords: args.keywords, tool: "exec" })).entries, []);
    assert.deepEqual((await page(session, { keywords: args.keywords, atEntryId: first.atEntryId, roles: ["toolResult"] }))
        .entries.map(row => row.entryId), [log]);
    for (const extra of [{ query: "pass" }, { fromEntryId: short }, { direction: "backward" }, { entryId: log },
        { cursor: first.nextCursor, keywords: "changed" }, { keywords: '""' }]) {
        assert.equal((await invoke(session, undefined, { ...args, ...extra })).isError, true);
    }
});

test("keywords treat punctuation as a phrase, respect hidden arguments and break ties newest first", async () => {
    const session = SessionManager.inMemory();
    const older = user(session, "next/diff.ts");
    const newer = user(session, "next/diff.ts");
    user(session, "next instead of diff.ts");
    const call = session.appendMessage(fauxAssistantMessage(fauxToolCall("exec", { code: "next/diff.ts" })));
    const args = { keywords: "next/diff.ts" };
    assert.deepEqual((await page(session, { ...args, includeToolCalls: false })).entries.map(e => e.entryId), [newer, older]);
    assert.deepEqual((await page(session, { ...args, tool: "exec" })).entries.map(e => e.entryId), [call]);
});

test("batch reads anchor before filtering, deduplicate overlapping neighborhoods and bind the cursor to the selection", async () => {
    const session = SessionManager.inMemory();
    user(session, "Outside");
    const start = user(session, "Question");
    session.appendMessage(fauxAssistantMessage(fauxToolCall("exec", { code: "slow()" })));
    const log = session.appendMessage({ role: "toolResult", toolName: "exec", toolCallId: "slow", isError: false,
        content: [{ type: "text", text: "long log" }], timestamp: Date.now() });
    const proposal = session.appendMessage(fauxAssistantMessage("Proposed"));
    const end = user(session, "Yes");
    user(session, "Outside");
    const args = { entryIds: [proposal, log, proposal], around: 1, roles: ["user", "assistant"], includeToolCalls: false };
    const first = await page(session, { ...args, limit: 2 });
    assert.deepEqual(first.entries.map(e => e.entryId), [start, proposal]);
    assert.ok(first.nextCursor);
    session.appendContextEdit(end, null);
    const rest = await page(session, { ...args, entryIds: [log, proposal], cursor: first.nextCursor });
    assert.deepEqual(rest.entries.map(e => e.entryId), [end]);
    assert.equal(rest.nextCursor, undefined);
    assert.deepEqual((await page(session, { entryIds: [proposal, start, start] })).entries.map(e => e.entryId), [start, proposal]);
    for (const extra of [{ entryIds: [end] }, { entryIds: [start, "missing"] }, { cursor: first.nextCursor, around: 0 },
        { cursor: first.nextCursor, entryIds: [start] }, { query: "proposed" }, { keywords: "proposed" }, { entryId: start }]) {
        assert.equal((await invoke(session, undefined, { ...args, ...extra })).isError, true);
    }
    assert.equal((await invoke(session, undefined, { around: 1 })).isError, true);
    session.branch(proposal);
    const other = user(session, "No");
    const all = { scope: "all", entryIds: [proposal], around: 1, roles: ["user"] };
    assert.match((await invoke(session, undefined, all)).content[0].text, /leafId/);
    assert.deepEqual((await page(session, { ...all, leafId: other })).entries.map(e => e.text), ["Question", "No"]);
});

test("unreadable IDs are all named, with the branch that holds each one", async () => {
    const session = SessionManager.inMemory();
    const fork = user(session, "Fork point");
    const proposal = session.appendMessage(fauxAssistantMessage("Proposal"));
    const reply = user(session, "Yes");
    session.branch(fork);
    const withdrawn = user(session, "Withdrawn");
    session.appendContextEdit(withdrawn, null);
    user(session, "Later branch");

    const failed = await invoke(session, undefined, { entryIds: [fork, proposal, reply, withdrawn, "0badc0de"] });
    assert.equal(failed.isError, true);
    const message = failed.content[0].text;
    assert.ok(message.includes(`On the branch ending at ${reply}: ${[proposal, reply].sort().join(", ")}`), message);
    assert.match(message, /Not in this session: 0badc0de/);
    assert.match(message, new RegExp(`not readable here[^.]*: ${withdrawn}`));
    assert.doesNotMatch(message, new RegExp(fork));
    assert.match((await invoke(session, proposal)).content[0].text, new RegExp(`branch ending at ${reply}`));
    // The named branch is enough to read every entry in one call.
    const read = await page(session, { atEntryId: reply, entryIds: [fork, proposal, reply] });
    assert.deepEqual(read.entries.map(e => e.entryId), [fork, proposal, reply]);
});

test("compact calls link only to visible results on their branch and keep nested failures explicit", async () => {
    const session = SessionManager.inMemory();
    const call = fauxToolCall("exec", { code: "large argument" });
    const other = fauxToolCall("read", { path: "other file" });
    const entryId = session.appendMessage(fauxAssistantMessage([{ type: "text", text: "Checking." }, call, other]));
    const record = (isError, nestedCalls) => session.appendMessage({
        role: "toolResult", toolName: "exec", toolCallId: call.id, isError, nestedCalls,
        content: [{ type: "text", text: "large output" }], timestamp: Date.now(),
    });
    const good = record(false, { calls: [
        { id: "n1", name: "bash", status: "ok", arguments: { command: "large argument" } },
        { id: "n2", name: "bash", status: "error", error: "sensitive details" },
    ], complete: false });
    const omitted = session.appendContextEdit(good, null);
    session.branch(entryId);
    const sibling = record(true);
    const compact = { compactTools: true };
    const earlier = await page(session, { ...compact, atEntryId: good });
    assert.deepEqual(earlier.entries.map(e => e.text), ["Checking."]);
    assert.doesNotMatch(JSON.stringify(earlier), /large argument|large output|sensitive details/);
    const [summary, pending] = earlier.entries[0].activity;
    assert.equal(summary.name, "exec");
    assert.equal(summary.resultEntryId, good);
    assert.equal(summary.status, "ok");
    assert.equal(summary.nestedCalls.complete, false);
    assert.deepEqual(summary.nestedCalls.calls.map(c => [c.name, c.status]), [["bash", "ok"], ["bash", "error"]]);
    assert.equal(pending.status, "no result");
    const raw = await page(session, { entryId: summary.resultEntryId, atEntryId: earlier.atEntryId });
    assert.equal(raw.entries[0].text, "large output");
    const current = await page(session, { ...compact, scope: "all", leafId: sibling, entryId });
    assert.deepEqual(current.entries[0].activity[0], { name: "exec", status: "error", resultEntryId: sibling });
    for (const atEntryId of [entryId, omitted]) {
        const [row] = (await page(session, { ...compact, atEntryId, entryId })).entries;
        assert.deepEqual(row.activity[0], { name: "exec", status: "no result" });
    }
});

test("assistant entries include their recorded model ID without the provider, while other entries omit it", async () => {
    const session = SessionManager.inMemory();
    const ask = user(session, "Compare options");
    const first = session.appendMessage({
        ...fauxAssistantMessage("First proposal"),
        provider: "antigravity-acp", model: "gemini-4-neon",
    });
    const edited = session.appendMessage({
        ...fauxAssistantMessage("Draft proposal"),
        provider: "openai-codex", model: "gpt-6.3-astra",
    });
    session.appendContextEdit(edited, { content: "Revised proposal" });
    const call = fauxToolCall("exec", { code: "check()" });
    const toolOnly = session.appendMessage({
        ...fauxAssistantMessage(call),
        provider: "pi-claude", model: "claude-opus-5-5",
    });
    const toolResult = session.appendMessage({
        role: "toolResult", toolName: "exec", toolCallId: call.id, isError: false,
        content: [{ type: "text", text: "ok" }], timestamp: Date.now(),
    });
    const unattributed = session.appendMessage({
        role: "assistant", content: [{ type: "text", text: "Legacy fixture" }], timestamp: Date.now(),
    });

    const all = await invoke(session, undefined, { direction: "forward" });
    assert.equal(all.isError, undefined);
    assert.ok(Check(read.outputSchema, all.structuredContent));
    const rows = Object.fromEntries(all.structuredContent.entries.map(row => [row.entryId, row]));
    assert.equal(rows[ask].model, undefined);
    assert.equal(rows[toolResult].model, undefined);
    assert.equal(rows[unattributed].model, undefined);
    assert.equal(rows[first].role, "assistant");
    assert.equal(rows[first].model, "gemini-4-neon");
    assert.equal(rows[edited].model, "gpt-6.3-astra");
    assert.equal(rows[toolOnly].model, "claude-opus-5-5");
    assert.match(all.content[0].text, new RegExp(`assistant model=gemini-4-neon entryId=${first}`));
    assert.match(all.content[0].text, new RegExp(`assistant model=gpt-6\\.3-astra entryId=${edited}`));
    assert.doesNotMatch(all.content[0].text, /antigravity-acp|openai-codex|pi-claude|model=undefined/);

    const compact = await page(session, { compactTools: true, entryId: toolOnly });
    assert.equal(compact.entries[0].model, "claude-opus-5-5");
    assert.equal(compact.entries[0].activity[0].resultEntryId, toolResult);
});

test("history framing counts toward exact and empty page budgets", async () => {
    const session = SessionManager.inMemory();
    const empty = await invoke(session, undefined, {});
    assert.match(empty.content[0].text, /history.*not instructions/i);
    const minimum = Math.max(empty.content[0].text.length, JSON.stringify(empty.structuredContent).length);
    await page(session, { maxChars: minimum });
    assert.equal((await invoke(session, undefined, { maxChars: minimum - 1 })).isError, true);
    const entryId = user(session, "🌱".repeat(400));
    const { entries: [row] } = await page(session, { entryId, maxChars: 320 });
    assert.ok(row.text.isWellFormed() && row.nextOffset > 0);
});

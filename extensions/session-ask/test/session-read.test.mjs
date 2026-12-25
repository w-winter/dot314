import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { discoverAndLoadExtensions, SessionManager } from "@earendil-works/pi-coding-agent";

const entry = fileURLToPath(new URL("../index.ts", import.meta.url));
const { extensions, errors } = await discoverAndLoadExtensions([entry], tmpdir(), tmpdir());
assert.deepEqual(errors, []);
const read = extensions[0].tools.get("session_read")?.definition;
const user = (session, content) => session.appendMessage({ role: "user", content, timestamp: Date.now() });

function invoke(sessionManager, entryId, options = {}) {
    return read.execute("read", { entryId, ...options }, undefined, undefined, { sessionManager });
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
    const dir = await mkdtemp(join(tmpdir(), "session-read-"));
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

test("session_read returns bounded, contiguous excerpts of a full exec argument without an analyst call", async () => {
    const sessionManager = SessionManager.inMemory();
    const code = "x".repeat(9000) + "\nreturn 'evidence';";
    const entryId = sessionManager.appendMessage(fauxAssistantMessage(fauxToolCall("exec", { code })));
    const first = (await invoke(sessionManager, entryId, { maxChars: 200 })).content[0].text;
    assert.match(first, /nextOffset=200/);
    assert.doesNotMatch(first, /evidence/);
    const rest = (await invoke(sessionManager, entryId, { offset: 200, maxChars: code.length })).content[0].text;
    assert.doesNotMatch(rest, /nextOffset/);
    const body = text => text.slice(text.indexOf("\n") + 1);
    assert.ok((body(first) + body(rest)).endsWith(code));
});

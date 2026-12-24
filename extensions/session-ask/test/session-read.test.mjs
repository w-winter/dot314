import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { createEventBus, discoverAndLoadExtensions, SessionManager } from "@earendil-works/pi-coding-agent";

const entry = fileURLToPath(new URL("../index.ts", import.meta.url));
const events = createEventBus();
const { extensions, errors } = await discoverAndLoadExtensions([entry], tmpdir(), tmpdir(), events);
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
    assert.equal(await readFile(path, "utf8"), source);
    await writeFile(path, JSON.stringify({ type: "session_meta", id: "codex" }));
    assert.equal((await invoke(child, id, { sessionPath: path })).isError, true);
});

test("PCC reads bounded excerpts of a full exec argument without an analyst call", async () => {
    const sessionManager = SessionManager.inMemory();
    const code = "x".repeat(9000) + "\nreturn 'evidence';";
    const entryId = sessionManager.appendMessage(fauxAssistantMessage(fauxToolCall("exec", { code })));
    const tools = [];
    events.emit("@howaboua/pi-codex-conversion.extension-code-mode-tools/v1", {
        refreshGates: false, add(provider) { tools.push(...provider()); },
    });
    const pcc = tools.find(t => t.name === "session_read");
    const result = await pcc.invoke({ entryId, maxChars: 200 }, { extensionContext: { sessionManager } }, new AbortController().signal);
    assert.match(result, /nextOffset=200/);
    assert.doesNotMatch(result, /evidence/);
    assert.match((await invoke(sessionManager, entryId, { offset: 8950 })).content[0].text, /return 'evidence';/);
});

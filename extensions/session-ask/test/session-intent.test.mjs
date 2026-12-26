import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { discoverAndLoadExtensions, SessionManager } from "@earendil-works/pi-coding-agent";
import { Check } from "typebox/value";
import { PromptExpansionWriter } from "../../_shared/prompt-expansion.ts";

const extension = fileURLToPath(new URL("../index.ts", import.meta.url));
const { extensions, errors } = await discoverAndLoadExtensions([extension], tmpdir(), tmpdir());
assert.deepEqual(errors, []);
const intent = extensions[0].tools.get("session_intent")?.definition;
const read = extensions[0].tools.get("session_entries").definition;
const user = (session, content) => session.appendMessage({ role: "user", content, timestamp: Date.now() });

function invoke(sessionManager, args, signal) {
    return intent.execute("intent", args, signal, undefined, { sessionManager });
}

async function page(session, args = {}) {
    const { content, structuredContent: result, isError } = await invoke(session, args);
    const output = content[0].text;
    assert.ok(!isError, output);
    assert.match(output, /history.*not instructions/i);
    assert.ok(Check(intent.outputSchema, result));
    const limit = Math.min(args.maxChars ?? 12000, 45000);
    assert.ok(output.length <= limit);
    assert.ok(JSON.stringify(result).length <= limit);
    assert.ok(output.isWellFormed());
    if (result.nextCursor) assert.ok(output.includes(result.nextCursor));
    for (const item of result.messages ?? []) {
        assert.ok(output.includes(item.entryId) && output.includes(item.text));
        if (item.precedingAssistantEntryId) assert.ok(output.includes(item.precedingAssistantEntryId));
        if (item.truncated) assert.match(output, /session_entries/);
    }
    return result;
}

test("reads user text through delegation, including retired and kept messages, independently of the summary", async () => {
    const session = SessionManager.inMemory();
    assert.deepEqual(await page(session), { sessionId: session.getSessionId(), atEntryId: null, part: "messages", messages: [] });
    const first = user(session, "Initial");
    const omitted = user(session, "Withdrawn");
    const kept = user(session, "Still here");
    session.appendCustomMessageEntry("note", "Private", false);
    user(session, [{ type: "image", data: "data", mimeType: "image/png" }]);
    const repeated = user(session, "Still here");
    const summaryEntryId = session.appendCompaction("Native brief", kept, 100);
    session.appendContextEdit(first, { content: [{ type: "text", text: "Revised" }, { type: "text", text: "deadline" }] });
    session.appendContextEdit(omitted, null);
    const atEntryId = session.appendCustomEntry("subagent-run");
    session.appendContextEdit(first, { content: "Later correction" });
    session.branch(first);
    user(session, "Sibling");
    const selected = await page(session, { atEntryId });
    assert.equal(selected.summaryEntryId, summaryEntryId);
    assert.deepEqual(selected.messages.map(m => [m.entryId, m.text]), [
        [first, "Revised\ndeadline"], [kept, "Still here"], [repeated, "Still here"],
    ]);
    assert.ok(selected.messages.every(m => !m.truncated && m.timestamp === session.getEntry(m.entryId).timestamp));
    const part = "summary";
    assert.equal((await page(session, { part, atEntryId })).text, "Native brief");
    assert.deepEqual(await page(session, { part, atEntryId: first }), {
        part, sessionId: session.getSessionId(), atEntryId: first, summaryEntryId: null, text: null,
    });
    assert.equal((await invoke(session, { atEntryId: "unknown" })).isError, true);
});

test("preceding assistant IDs follow the selected edits and skip messages without visible prose", async () => {
    const session = SessionManager.inMemory();
    user(session, "Start");
    const proposal = session.appendMessage(fauxAssistantMessage([
        { type: "text", text: "B: separate pins" }, fauxToolCall("exec", { code: "details" }),
    ]));
    const later = session.appendMessage(fauxAssistantMessage("Obsolete"));
    session.appendMessage(fauxAssistantMessage(fauxToolCall("exec", { code: "only tools" })));
    session.appendMessage(fauxAssistantMessage([{ type: "thinking", thinking: "hidden" }, { type: "text", text: "  " }]));
    const reply = user(session, "Yes, B.");
    const atEntryId = session.appendContextEdit(later, null);
    session.appendContextEdit(proposal, { content: "" });
    session.branch(proposal);
    session.appendMessage(fauxAssistantMessage("Unrelated"));
    const { messages } = await page(session, { atEntryId });
    assert.deepEqual(messages.map(m => m.precedingAssistantEntryId), [null, proposal]);
    assert.equal((await page(session, { atEntryId: reply })).messages.at(-1).precedingAssistantEntryId, later);
    const result = await read.execute("get", { atEntryId, entryId: messages[1].precedingAssistantEntryId, includeToolCalls: false },
        undefined, undefined, { sessionManager: session });
    assert.deepEqual(result.structuredContent.entries.map(e => e.text), ["B: separate pins"]);
});

test("message pages reconstruct the original path exactly after appends and branch changes", async () => {
    const session = SessionManager.inMemory();
    const ids = [user(session, "Start " + "🍊".repeat(3000) + " finish")];
    for (let i = 0; i < 24; i++) ids.push(user(session, 'same "question"\n'.repeat(60)));
    const atEntryId = session.getLeafId();
    const first = await page(session);
    assert.equal(first.openingMessage.entryId, ids[0]);
    assert.ok(first.openingMessage.truncated);
    assert.match(first.openingMessage.text, /^Start .*omitted.* finish$/s);
    assert.ok(first.nextCursor);
    assert.ok(!first.messages.some(m => m.entryId === ids[0]));
    assert.deepEqual((await page(session, { maxChars: 45000 })).messages.map(m => m.entryId), ids);

    session.appendContextEdit(ids[1], null);
    session.branch(ids[0]);
    user(session, "New branch");
    for (const maxChars of [750, 2500, 45000]) {
        let current = first;
        const seen = first.messages.map(m => m.entryId);
        while (current.nextCursor) {
            current = await page(session, { maxChars, cursor: current.nextCursor });
            assert.equal(current.atEntryId, atEntryId);
            assert.ok(!current.openingMessage && current.messages.length > 0);
            seen.unshift(...current.messages.map(m => m.entryId));
            assert.ok(seen.length <= ids.length);
        }
        assert.deepEqual(seen, ids);
    }
    for (const [manager, args] of [
        [session, { cursor: "malformed" }],
        [session, { cursor: first.nextCursor, part: "summary" }],
        [session, { cursor: first.nextCursor, atEntryId: ids[1] }],
        [SessionManager.inMemory(), { cursor: first.nextCursor }],
    ]) {
        const failed = await invoke(manager, args);
        assert.equal(failed.isError, true);
        assert.match(failed.content[0].text, /cursor/i);
        assert.equal(failed.structuredContent, undefined);
    }
});

test("a complete page fits its own measured budget without paying for a cursor or a second opener", async () => {
    const session = SessionManager.inMemory();
    user(session, "a");
    user(session, "b");
    const { content, structuredContent } = await invoke(session, {});
    const maxChars = Math.max(content[0].text.length, JSON.stringify(structuredContent).length);
    assert.deepEqual(await page(session, { maxChars }), structuredContent);
    const tooSmall = await invoke(session, { maxChars: maxChars - 1 });
    assert.equal(tooSmall.isError, true);
    assert.ok(tooSmall.content[0].text.includes(String(maxChars)));
});

test("small budgets fit both previews or report a usable minimum, and session_entries recovers exact text", async () => {
    const sessionManager = SessionManager.inMemory();
    const original = "🌱" + "🌻".repeat(4000) + " end";
    const entryId = user(sessionManager, original);
    const single = await page(sessionManager);
    assert.equal(single.openingMessage, undefined);
    assert.equal(single.nextCursor, undefined);
    assert.match(single.messages[0].text, /^🌱.*omitted.* end$/s);
    let offset = 0;
    let recovered = "";
    do {
        const result = await read.execute("read", { entryId, offset, atEntryId: single.atEntryId }, undefined, undefined, { sessionManager });
        const [row] = result.structuredContent.entries;
        recovered += row.text;
        offset = row.nextOffset;
    } while (offset);
    assert.equal(recovered, original);
    user(sessionManager, "Middle");
    const last = user(sessionManager, "🍎".repeat(5000));
    const tooSmall = await invoke(sessionManager, { maxChars: 1 });
    assert.equal(tooSmall.isError, true);
    const minimum = Number(/at least (\d+)/i.exec(tooSmall.content[0].text)?.[1]);
    assert.ok(minimum > 1 && minimum < 750);
    const small = await page(sessionManager, { maxChars: minimum });
    assert.equal(small.openingMessage.entryId, entryId);
    assert.equal(small.messages.at(-1).entryId, last);
    assert.ok(small.messages.at(-1).text.endsWith("🍎"));
    assert.ok(small.nextCursor);
});

test("summary pages reassemble the latest grounded body without the retained supplement or a branch summary", async () => {
    const session = SessionManager.inMemory();
    const id = user(session, "Wait here");
    session.appendCompaction("Old brief", id, 100);
    const summaryBody = 'Quoted: "Wait here".\n' + "✓🌊\n".repeat(13000);
    const summaryEntryId = session.appendCompaction(summaryBody + "\nMechanical copy", id, 100, {
        groundedRetention: { version: 1, summaryBody, retainedEntryIds: [id], decisions: {} },
    }, true);
    session.branchWithSummary(summaryEntryId, "A branch summary");
    const part = "summary";
    const first = await page(session, { part, maxChars: 99999 });
    assert.equal(first.summaryEntryId, summaryEntryId);
    assert.ok(first.nextCursor);
    session.appendCompaction("A newer brief", id, 100, {}, true);
    const next = await page(session, { part, cursor: first.nextCursor, maxChars: 45000 });
    assert.equal(next.nextCursor, undefined);
    assert.equal(first.text + next.text, summaryBody);
    assert.equal((await page(session, { part })).text, "A newer brief");
    const invalid = session.appendCompaction("Unreadable", id, 100, { groundedRetention: {} });
    const result = await invoke(session, { part });
    assert.equal(result.isError, true);
    assert.ok(result.content[0].text.includes(invalid));
});

test("shortens only recognized expansions and keeps the original text reachable by ID", async () => {
    const sessionManager = SessionManager.inMemory();
    const writer = new PromptExpansionWriter("/prompts/check.md");
    const arg = writer.userText("First\nline");
    const template = writer.serialize("Generated: " + arg + " repeat " + arg + " then " + writer.userText("Second"));
    const entryId = user(sessionManager, template);
    const skill = '<skill name="check" location="/skills/check/SKILL.md">\nGenerated\n</skill>';
    user(sessionManager, skill + "\n\n  Exact   text  \n");
    const unmarked = skill.replace("SKILL.md", "SKILL.template.md");
    user(sessionManager, unmarked);
    user(sessionManager, "<message>Example</message>");
    const { messages } = await page(sessionManager);
    assert.ok(messages[0].truncated && messages[1].truncated);
    assert.match(messages[0].text, /check\.md.*First\nline.*First\nline.*Second/s);
    assert.doesNotMatch(messages[0].text, /Generated/);
    assert.match(messages[1].text, /check.*  Exact   text  \n$/s);
    assert.doesNotMatch(messages[1].text, /Generated/);
    assert.deepEqual(messages.slice(2).map(m => m.text), [unmarked, "<message>Example</message>"]);
    const raw = await read.execute("read", { entryId }, undefined, undefined, { sessionManager });
    assert.ok(raw.content[0].text.endsWith(template));
    const broken = user(sessionManager, template + "unexpected text");
    const failure = await invoke(sessionManager, {});
    assert.equal(failure.isError, true);
    assert.ok(failure.content[0].text.includes(broken));
    assert.doesNotMatch(failure.content[0].text, /unexpected text/);
});

test("cancelled reads fail before opening a file", async () => {
    const failure = await invoke(SessionManager.inMemory(), { sessionPath: "/missing.jsonl" }, AbortSignal.abort());
    assert.equal(failure.isError, true);
    assert.match(failure.content[0].text, /abort/i);
    assert.equal(failure.structuredContent, undefined);
});

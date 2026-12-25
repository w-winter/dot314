import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { discoverAndLoadExtensions, SessionManager } from "@earendil-works/pi-coding-agent";

const finance = { entryId: "ba5eba11", role: "user", quote: "Wait for finance." };
function answer(text, evidence, uncertainties = []) {
    const response = fauxAssistantMessage(fauxToolCall("session_answer", { answer: text, evidence, uncertainties }), { stopReason: "toolUse" });
    response.usage = { ...response.usage, input: 25, totalTokens: 25 };
    return response;
}

async function analyst(t, reply, { headerType = "session", signal, history = [], selection = {} } = {}) {
    const dir = await mkdtemp(join(tmpdir(), "session-ask-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, "session.jsonl");
    const entries = [
        { type: headerType, version: 3, id: "fixture", cwd: dir },
        { type: "message", id: "ba5eba11", parentId: null, message: { role: "user", content: "Wait for finance." } },
        ...history,
    ];
    await writeFile(path, entries.map((entry) => JSON.stringify(entry)).join("\n"));
    const entry = fileURLToPath(new URL("../index.ts", import.meta.url));
    const { extensions, errors } = await discoverAndLoadExtensions([entry], dir, dir);
    assert.deepEqual(errors, []);
    const tool = extensions[0].tools.get("session_ask").definition;
    const model = { provider: "test", api: "test-only", id: "analyst" };
    const ctx = {
        model,
        sessionManager: SessionManager.inMemory(dir),
        modelRegistry: {
            find: () => model,
            hasConfiguredAuth: () => true,
            streamSimple: (_model, context, options) => ({ result: () => reply(context.messages, options, context.tools) }),
        },
    };
    return tool.execute("ask", { question: "What did the user say in entry ba5eba11?", sessionPath: path, ...selection }, signal, undefined, ctx);
}

test("the analyst investigates and verifies citations only through the specified parent entry", async t => {
    const atEntryId = "22222222";
    const history = [
        { type: "context_edit", id: "11111111", parentId: finance.entryId, targetId: finance.entryId, replacement: { content: "Wait for legal." } },
        { type: "custom", id: atEntryId, parentId: "11111111", customType: "subagent-run" },
        { type: "context_edit", id: "33333333", parentId: atEntryId, targetId: finance.entryId, replacement: null },
        { type: "message", id: "44444444", parentId: finance.entryId, message: { role: "user", content: "Proceed now." } },
    ];
    const result = await analyst(t, messages => {
        if (messages.length === 1) {
            assert.ok(messages[0].content[0].text.includes(atEntryId));
            return fauxAssistantMessage(fauxToolCall("session_window", { startIndex: 1, limit: 10 }), { stopReason: "toolUse" });
        }
        if (messages.length === 3) {
            const window = messages.at(-1).content[0].text;
            assert.match(window, /Wait for legal/);
            assert.doesNotMatch(window, /finance|Proceed/);
            return answer("Wait for finance.", [finance]);
        }
        assert.equal(messages.at(-1).isError, true);
        return answer("Wait for legal.", [{ ...finance, quote: "Wait for legal." }]);
    }, { history, selection: { atEntryId } });
    assert.equal(result.isError, false, result.content[0].text);
    assert.equal(result.details.leafId, atEntryId);
    assert.equal(result.details.evidence[0].leafId, atEntryId);

    for (const selection of [{ atEntryId: "missing" }, { atEntryId, scope: "all" }, { atEntryId, leafId: "44444444" }]) {
        const invalid = await analyst(t, () => assert.fail("unexpected model request"), { history, selection });
        assert.equal(invalid.isError, true);
        assert.match(invalid.content[0].text, /atEntryId/);
    }
});

test("the registered analyst can find a compaction cue by Pi entry ID", async (t) => {
    let effort;
    const result = await analyst(t, (messages, options) => {
        effort = options.reasoning ?? "off";
        if (messages.length === 1) {
            return fauxAssistantMessage(fauxToolCall("session_search", { query: "ba5eba11" }), { stopReason: "toolUse" });
        }
        assert.match(messages.at(-1).content[0].text, /Wait for finance\./);
        return answer("Wait for clearance.", [finance]);
    });
    assert.match(result.content[0].text, /Wait for finance\./);
    assert.ok(result.content[0].text.includes(`thinking=${effort}`));
    assert.equal(result.usage.input, 25);
    assert.equal(result.details.turns, 2);
});

test("the analyst can extract late evidence without sending the whole result to the model", async (t) => {
    const history = [{
        type: "message", id: "c0ffee00", parentId: "ba5eba11",
        message: { role: "toolResult", toolName: "exec", content: [{ type: "text", text: "filler ".repeat(200) + "copyLimit=0" }] },
    }];
    const code = [
        "const rows = await tools.read_entries();",
        "return rows.filter(e => e.text.includes('copyLimit=0')).map(e => e.id);",
    ].join("\n");
    const result = await analyst(t, (messages, _options, tools) => {
        if (messages.length === 1) {
            assert.ok(tools.some(tool => tool.name === "session_code"));
            return fauxAssistantMessage(fauxToolCall("session_code", { code }), { stopReason: "toolUse" });
        }
        assert.equal(messages.at(-1).content[0].text, '["c0ffee00"]');
        return answer("The limit was zero.", [{ entryId: "c0ffee00", role: "toolResult", quote: "copyLimit=0" }]);
    }, { history });
    assert.match(result.content[0].text, /c0ffee00/);
    assert.doesNotMatch(result.content[0].text, /filler/);
});

test("analyst scripts cannot invoke the main agent's tools", async (t) => {
    const result = await analyst(t, (messages) => {
        if (messages.length === 1) {
            return fauxAssistantMessage(fauxToolCall("session_code", { code: "return await tools.exec_command({})" }), { stopReason: "toolUse" });
        }
        const reply = messages.at(-1);
        assert.ok(reply.isError);
        assert.match(reply.content[0].text, /exec_command/);
        return answer("", [], ["The script could not invoke exec_command."]);
    });
    assert.match(result.content[0].text, /exec_command/);
});

test("search pages through the newest matching tool results and shows the matching passage", async t => {
    const row = (id, parentId, toolName, text) => ({
        type: "message", id, parentId, message: { role: "toolResult", toolName, content: [{ type: "text", text }] },
    });
    const history = [
        row("11111111", "ba5eba11", "exec", "Rollout approved."),
        row("22222222", "11111111", "exec", "Earlier noise\n".repeat(900) + "Correction: rollout postponed."),
        row("33333333", "22222222", "bash", "Rollout from a different tool."),
        { type: "message", id: "44444444", parentId: "33333333", message: fauxAssistantMessage(fauxToolCall("exec", { code: "rollout()" })) },
    ];
    const pages = [];
    const result = await analyst(t, messages => {
        const query = { query: "rollout", role: "toolResult", tool: "exec", limit: 1 };
        if (messages.length > 1) {
            pages.push(messages.at(-1).content[0].text);
            if (pages.length === 2) return answer("Postponed.", [{ entryId: "22222222", role: "toolResult", quote: "rollout postponed." }]);
            query.cursor = Number(/nextCursor=(\d+)/.exec(pages[0])?.[1]);
        }
        return fauxAssistantMessage(fauxToolCall("session_search", query), { stopReason: "toolUse" });
    }, { history });
    assert.ok(!result.isError);
    assert.match(pages[0], /Correction: rollout postponed/);
    assert.match(pages[0], /nextCursor=\d+/);
    assert.doesNotMatch(pages[0], /11111111|33333333|44444444/);
    assert.match(pages[1], /Rollout approved/);
    assert.doesNotMatch(pages[1], /nextCursor|postponed/);
});

test("analyst tools distinguish a grounded summary, custom message, and original evidence", async t => {
    const history = [
        { type: "custom_message", id: "f1eef1ee", parentId: "ba5eba11", customType: "intercom_message", content: "Colleague: payment cleared." },
        { type: "compaction", id: "dededede", parentId: "f1eef1ee", firstKeptEntryId: "f1eef1ee",
            summary: "Earlier summary\nA stale copy of the message.", details: { groundedRetention: {
                version: 1, summaryBody: "Earlier summary", retainedEntryIds: ["ba5eba11"],
                decisions: { ba5eba11: { contentHash: "a".repeat(64), action: "reference", note: "Old description." } },
            } },
        },
    ];
    let output;
    await analyst(t, messages => {
        if (messages.length === 1) return fauxAssistantMessage([
            fauxToolCall("session_read", { entryId: "dededede" }),
            fauxToolCall("session_search", { query: "cleared", role: "custom" }),
        ], { stopReason: "toolUse" });
        output = messages.slice(-2).map(m => m.content[0].text);
        return answer("Payment cleared.", [{ entryId: "f1eef1ee", role: "custom", quote: "payment cleared." }]);
    }, { history });
    assert.match(output[0], /Earlier summary/);
    assert.match(output[0], /ba5eba11:reference/);
    assert.doesNotMatch(output[0], /stale copy|Wait for finance/);
    assert.match(output[1], /intercom_message.*Colleague: payment cleared/s);
});

test("rejects citations to another branch, incorrect roles, invented text and unsupported labels", async t => {
    const history = [
        { type: "message", id: "00000001", parentId: "ba5eba11", message: { role: "user", content: "Proceed now." } },
        { type: "message", id: "00000002", parentId: "ba5eba11", message: { role: "assistant", content: [
            { type: "text", text: "One part" }, { type: "text", text: "Another part" },
        ] } },
        { type: "message", id: "00000003", parentId: "00000002", message: { role: "user", content: [
            { type: "text", text: "Not approved" }, { type: "text", text: "unless finance signs" },
        ] } },
    ];
    const invalid = [
        answer("Proceed.", [{ entryId: "00000001", role: "user", quote: "Proceed now." }]),
        answer("Proceed.", [{ entryId: "ba5eba11", role: "assistant", quote: "Wait for finance." }]),
        answer("Proceed.", [{ entryId: "ba5eba11", role: "user", quote: "Proceed now." }]),
        answer("Proceed.", [{ entryId: "00000002", role: "assistant", quote: "One part\nAnother part" }]),
        answer("Proceed.", [{ entryId: "00000003", role: "user", quote: "approved\nunless finance" }]),
        answer("Proceed.", [{ entryId: "ba5eba11", role: "user", quote: "entryId=ba5eba11" }]),
        answer("Proceed [#99999].", [finance]),
        answer('The user said "Proceed immediately."', [finance]),
        answer("Proceed.", []),
    ];
    const rejections = [];
    const result = await analyst(t, messages => {
        if (messages.length > 1) rejections.push(messages.at(-1).isError);
        return invalid.shift() ?? answer('The user said "Wait for finance."', [finance]);
    }, { history });
    assert.ok(!result.isError);
    assert.ok(!invalid.length && rejections.length && rejections.every(Boolean));
    assert.match(result.content[0].text, /\[#2\].*ba5eba11.*user/);
    assert.doesNotMatch(result.content[0].text, /Proceed|99999/);
    assert.equal(result.details.evidence[0].quote, "Wait for finance.");
});

test("reports a gap explicitly and never accepts an unstructured answer as evidence", async t => {
    const missing = await analyst(t, () => answer("", [], ["No approval appears in the selected branch."]));
    assert.deepEqual(missing.details.evidence, []);
    assert.match(missing.content[0].text, /No approval appears/);
    const invented = await analyst(t, () => fauxAssistantMessage("Go ahead [#99999]."));
    assert.equal(invented.isError, true);
    assert.doesNotMatch(invented.content[0].text, /Go ahead|99999/);
});

test("an analyst provider failure is reported instead of returning an empty answer", async (t) => {
    const result = await analyst(t, () => fauxAssistantMessage([], { stopReason: "error", errorMessage: "Analyst unavailable" }));
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /Analyst unavailable/);
});

test("a Codex CLI log is rejected before asking the analyst", async (t) => {
    const result = await analyst(t, () => assert.fail("unexpected model request"), { headerType: "session_meta" });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /Pi session/);
});

test("a cancelled question never reaches the analyst", async (t) => {
    const signal = AbortSignal.abort(new Error("Question cancelled"));
    const result = await analyst(t, () => assert.fail("unexpected model request"), { signal });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /Question cancelled/);
});

test("cancelling during a script stops the investigation before the next request", async (t) => {
    const controller = new AbortController();
    const result = await analyst(t, (messages) => {
        assert.equal(messages.length, 1);
        setImmediate(() => controller.abort(new Error("Script cancelled")));
        return fauxAssistantMessage(fauxToolCall("session_code", { code: "return await tools.read_entries()" }), { stopReason: "toolUse" });
    }, { signal: controller.signal });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /Script cancelled/);
});

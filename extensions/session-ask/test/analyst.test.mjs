import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { discoverAndLoadExtensions, SessionManager } from "@earendil-works/pi-coding-agent";

const opening = { entryId: "ba5eba11", role: "user", quote: "Wait for foo." };
function script(code) {
    return fauxAssistantMessage(fauxToolCall("codemode", { code }), { stopReason: "toolUse" });
}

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
        { type: "message", id: "ba5eba11", parentId: null, message: { role: "user", content: "Wait for foo." } },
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
        { type: "context_edit", id: "11111111", parentId: opening.entryId, targetId: opening.entryId, replacement: { content: "Wait for bar." } },
        { type: "custom", id: atEntryId, parentId: "11111111", customType: "subagent-run" },
        { type: "context_edit", id: "33333333", parentId: atEntryId, targetId: opening.entryId, replacement: null },
        { type: "message", id: "44444444", parentId: opening.entryId, message: { role: "user", content: "Proceed now." } },
    ];
    const result = await analyst(t, messages => {
        if (messages.length === 1) {
            assert.ok(messages[0].content[0].text.includes(atEntryId));
            return script('return await tools.session_entries({direction: "forward", limit: 10})');
        }
        if (messages.length === 3) {
            const window = messages.at(-1).content[0].text;
            assert.match(window, /Wait for bar/);
            assert.doesNotMatch(window, /Wait for foo|Proceed/);
            return answer("Wait for foo.", [opening]);
        }
        assert.equal(messages.at(-1).isError, true);
        return answer("Wait for bar.", [{ ...opening, quote: "Wait for bar." }]);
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
            return script('return (await tools.session_entries({entryId: "ba5eba11"})).entries[0].text');
        }
        assert.match(messages.at(-1).content[0].text, /Wait for foo\./);
        return answer("Wait before proceeding.", [opening]);
    });
    assert.match(result.content[0].text, /Wait for foo\./);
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
        "const { entries: rows } = await tools.session_entries({});",
        "return rows.filter(e => e.text.includes('copyLimit=0')).map(e => e.entryId);",
    ].join("\n");
    const result = await analyst(t, (messages, _options, tools) => {
        if (messages.length === 1) {
            assert.ok(tools.some(tool => tool.name === "codemode"));
            return script(code);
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
            return script("return await tools.exec_command({})");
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
        if (messages.length === 1) return script(`
            const args = { query: "rollout", roles: ["toolResult"], tool: "exec", limit: 1 };
            const first = await tools.session_entries(args);
            return [first, await tools.session_entries({ ...args, cursor: first.nextCursor })];
        `);
        pages.push(...JSON.parse(messages.at(-1).content[0].text));
        return answer("Postponed.", [{ entryId: "22222222", role: "toolResult", quote: "rollout postponed." }]);
    }, { history });
    assert.ok(!result.isError);
    assert.deepEqual(pages.flatMap(p => p.entries.map(e => e.entryId)), ["22222222", "11111111"]);
    assert.match(pages[0].entries[0].text, /Correction: rollout postponed/);
    assert.match(pages[1].entries[0].text, /Rollout approved/);
    assert.equal(pages[1].nextCursor, undefined);
});

test("analyst tools distinguish a grounded summary, custom message, and original evidence", async t => {
    const history = [
        { type: "custom_message", id: "f1eef1ee", parentId: "ba5eba11", customType: "intercom_message", content: "Colleague: build passed." },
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
            fauxToolCall("codemode", { code: 'return await tools.session_entries({entryId: "dededede"})' }),
            fauxToolCall("codemode", { code: 'return await tools.session_entries({query: "passed", roles: ["custom"]})' }),
        ], { stopReason: "toolUse" });
        output = messages.slice(-2).map(m => m.content[0].text);
        return answer("Build passed.", [{ entryId: "f1eef1ee", role: "custom", quote: "build passed." }]);
    }, { history });
    assert.match(output[0], /Earlier summary/);
    assert.match(output[0], /ba5eba11:reference/);
    assert.doesNotMatch(output[0], /stale copy|Wait for foo/);
    assert.match(output[1], /intercom_message.*Colleague: build passed/s);
});

test("analyst scans follow the chosen revision across pages and can cite its shared ancestors", async t => {
    const history = [
        { type: "message", id: "proposal", parentId: opening.entryId, message: fauxAssistantMessage("Check with foo.") },
        { type: "context_edit", id: "first", parentId: "proposal", targetId: "proposal", replacement: { content: "Check with bar." } },
        { type: "message", id: "barReply", parentId: "first", message: { role: "user", content: "No." } },
        { type: "context_edit", id: "second", parentId: "proposal", targetId: "proposal", replacement: { content: "Check with qux." } },
        { type: "message", id: "quxReply", parentId: "second", message: { role: "user", content: "Yes." } },
    ];
    const result = await analyst(t, messages => {
        if (messages.length === 1) {
            return script(`
                const all = await tools.session_entries();
                const { entries: [hit] } = await tools.session_entries({keywords: "check qu*"});
                let ambiguous;
                try { await tools.session_entries({fromEntryId: hit.entryId}); } catch (e) { ambiguous = e.message; }
                const scan = {fromEntryId: hit.entryId, leafId: hit.leafId, direction: "forward", limit: 1};
                const first = await tools.session_entries(scan);
                const next = await tools.session_entries({...scan, cursor: first.nextCursor});
                const replies = await tools.session_entries({...scan, roles: ["user"]});
                const onBar = await tools.session_entries({entryId: hit.entryId, leafId: "barReply"});
                const earlier = await tools.session_entries({fromEntryId: hit.entryId, leafId: "barReply", roles: ["user"]});
                const context = await tools.session_entries({entryIds: [hit.entryId], around: 1, leafId: hit.leafId});
                text({ count: all.entries.length, ambiguous, first, next, replies, onBar, earlier, context });
            `);
        }
        assert.equal(messages.length, 3, messages.at(-1).content[0].text);
        const observed = JSON.parse(messages.at(-1).content[0].text);
        assert.equal(observed.count, 5);
        assert.deepEqual(observed.context.entries.map(e => e.text), ["Wait for foo.", "Check with qux.", "Yes."]);
        assert.match(observed.ambiguous, /Specify leafId/);
        assert.equal(observed.first.entries[0].text, "Check with qux.");
        assert.ok(observed.first.nextCursor);
        assert.equal(observed.next.entries[0].text, "Yes.");
        assert.equal(observed.next.nextCursor, undefined);
        assert.equal(observed.replies.entries[0].text, "Yes.");
        assert.equal(observed.onBar.entries[0].text, "Check with bar.");
        const [shared] = observed.earlier.entries;
        assert.equal(shared.entryId, opening.entryId);
        assert.equal(shared.leafId, "barReply");
        return answer("Wait for foo.", [{ ...opening, leafId: shared.leafId }]);
    }, { history, selection: { scope: "all" } });
    assert.ok(!result.isError, result.content[0].text);
    assert.equal(result.details.evidence[0].leafId, "barReply");
});

test("verified assistant citations include the recorded model and reject quoting the model label", async t => {
    const history = [
        {
            type: "message", id: "gemini01", parentId: opening.entryId,
            message: { ...fauxAssistantMessage("Use separate pins."), provider: "antigravity-acp", model: "gemini-4-neon" },
        },
        {
            type: "context_edit", id: "gemini02", parentId: "gemini01", targetId: "gemini01",
            replacement: { content: "Use separate per-session pins." },
        },
    ];
    const result = await analyst(t, messages => {
        if (messages.length === 1) {
            return script('return (await tools.session_entries({entryId: "gemini01"})).entries.map(e => ({ role: e.role, model: e.model, text: e.text }))');
        }
        if (messages.length === 3) {
            assert.deepEqual(JSON.parse(messages.at(-1).content[0].text), [
                { role: "assistant", model: "gemini-4-neon", text: "Use separate per-session pins." },
            ]);
            return answer("Gemini proposed separate pins.", [
                { entryId: "gemini01", role: "assistant", quote: "model=gemini-4-neon" },
            ]);
        }
        assert.equal(messages.at(-1).isError, true);
        return answer("Gemini proposed separate per-session pins.", [
            { entryId: "gemini01", role: "assistant", quote: "Use separate per-session pins." },
            opening,
        ]);
    }, { history });
    assert.equal(result.isError, false, result.content[0].text);
    assert.equal(result.details.evidence[0].model, "gemini-4-neon");
    assert.equal(result.details.evidence[1].model, undefined);
    assert.match(result.content[0].text, /entryId=gemini01 assistant model=gemini-4-neon: "Use separate per-session pins\."/);
    assert.match(result.content[0].text, /entryId=ba5eba11 user: "Wait for foo\."/);
    assert.doesNotMatch(result.content[0].text, /antigravity-acp/);
});

test("the analyst can follow compact activity but cannot cite it as source text", async t => {
    const call = fauxToolCall("exec", { code: "run()" });
    const history = [
        { type: "message", id: "request", parentId: opening.entryId, message: fauxAssistantMessage(call) },
        { type: "message", id: "result", parentId: "request", message: { role: "toolResult", toolCallId: call.id,
            toolName: "exec", isError: false, content: [{ type: "text", text: "9 tests passed" }] } },
    ];
    const result = await analyst(t, messages => {
        if (messages.length === 1) return script(`
            const { entries: [row] } = await tools.session_entries({compactTools: true, roles: ["assistant"]});
            const { resultEntryId } = row.activity[0];
            text((await tools.session_entries({entryId: resultEntryId})).entries[0].text);
        `);
        if (messages.length === 3) {
            assert.equal(messages.at(-1).content[0].text, "9 tests passed");
            return answer("Passed.", [{ entryId: "request", role: "assistant", quote: "resultEntryId=result" }]);
        }
        assert.equal(messages.at(-1).isError, true);
        return answer("Passed.", [{ entryId: "result", role: "toolResult", quote: "9 tests passed" }]);
    }, { history });
    assert.ok(!result.isError, result.content[0].text);
    assert.equal(result.details.evidence[0].entryId, "result");
});

test("a caller-selected leaf limits both analyst scans and citations", async t => {
    const history = ["left", "right"].map(id => ({
        type: "message", id, parentId: opening.entryId, message: { role: "user", content: id },
    }));
    const result = await analyst(t, messages => {
        if (messages.length === 1) return script('return await tools.session_entries({fromEntryId: "ba5eba11", leafId: "right"})');
        assert.equal(messages.at(-1).isError, true);
        if (messages.length === 3) return answer("Wait.", [{ ...opening, leafId: "right" }]);
        return answer("Wait.", [{ ...opening, leafId: "left" }]);
    }, { history, selection: { scope: "all", leafId: "left" } });
    assert.ok(!result.isError, result.content[0].text);
    assert.equal(result.details.evidence[0].leafId, "left");
});

test("analyst scripts cannot change their selected session or branch and receive field-level schema errors", async t => {
    const result = await analyst(t, messages => {
        if (messages.length === 1) return script(`
            for (const args of [{sessionPath: "/other.jsonl"}, {scope: "all"}, {atEntryId: "later"}, {roles: ["tool"]}]) {
                try { await tools.session_entries(args); text("accepted"); } catch (e) { text(e.message); }
            }
        `);
        const lines = messages.at(-1).content[0].text.split("\n");
        assert.equal(lines.length, 4);
        assert.match(lines[0], /sessionPath/);
        assert.match(lines[1], /scope/);
        assert.match(lines[2], /atEntryId/);
        assert.match(lines[3], /roles\/0.*toolResult/);
        return answer("", [], ["No other sessions available."]);
    });
    assert.ok(!result.isError, result.content[0].text);
});

test("rejects citations to another branch, incorrect roles, invented text and unsupported labels", async t => {
    const history = [
        { type: "message", id: "00000001", parentId: "ba5eba11", message: { role: "user", content: "Proceed now." } },
        { type: "message", id: "00000002", parentId: "ba5eba11", message: { role: "assistant", content: [
            { type: "text", text: "One part" }, { type: "text", text: "Another part" },
        ] } },
        { type: "message", id: "00000003", parentId: "00000002", message: { role: "user", content: [
            { type: "text", text: "Not approved" }, { type: "text", text: "unless bar agrees" },
        ] } },
    ];
    const invalid = [
        answer("Proceed.", [{ entryId: "00000001", role: "user", quote: "Proceed now." }]),
        answer("Proceed.", [{ entryId: "ba5eba11", role: "assistant", quote: "Wait for foo." }]),
        answer("Proceed.", [{ entryId: "ba5eba11", role: "user", quote: "Proceed now." }]),
        answer("Proceed.", [{ entryId: "00000002", role: "assistant", quote: "One part\nAnother part" }]),
        answer("Proceed.", [{ entryId: "00000003", role: "user", quote: "approved\nunless bar" }]),
        answer("Proceed.", [{ entryId: "ba5eba11", role: "user", quote: "entryId=ba5eba11" }]),
        answer("Proceed [#99999].", [opening]),
        answer('The user said "Proceed immediately."', [opening]),
        answer("Proceed.", []),
    ];
    const rejections = [];
    const result = await analyst(t, messages => {
        if (messages.length > 1) rejections.push(messages.at(-1).isError);
        return invalid.shift() ?? answer('The user said "Wait for foo."', [opening]);
    }, { history });
    assert.ok(!result.isError);
    assert.ok(!invalid.length && rejections.length && rejections.every(Boolean));
    assert.match(result.content[0].text, /\[#2\].*ba5eba11.*user/);
    assert.doesNotMatch(result.content[0].text, /Proceed|99999/);
    assert.equal(result.details.evidence[0].quote, "Wait for foo.");
});

test("the analyst can correct all citation and quotation errors in one submission", async t => {
    let feedback;
    const result = await analyst(t, messages => {
        if (messages.length === 1) {
            return answer('They said "go ahead" [#2].', [
                { ...opening, role: "assistant" },
                { ...opening, quote: "Not there." },
                { ...opening, entryId: "missing" },
                { ...opening, quote: "" },
            ], ['What did "tomorrow" mean?']);
        }
        feedback = messages.at(-1).content[0].text;
        return answer("Wait.", [opening]);
    });
    assert.equal(result.isError, false, result.content[0].text);
    assert.equal(result.details.turns, 2);
    assert.match(feedback, /evidence\[0\].*role.*user/i);
    assert.match(feedback, /evidence\[1\].*quote/i);
    assert.match(feedback, /evidence\[2\].*entryId/i);
    assert.match(feedback, /evidence\[3\].*quote/i);
    assert.match(feedback, /inline.*(label|citation)/i);
    assert.match(feedback, /go ahead/);
    assert.match(feedback, /tomorrow/);
    assert.doesNotMatch(result.content[0].text, /go ahead|tomorrow/);
});

test("the analyst sees the turn budget and the final search never runs", async t => {
    const sandbox = t.mock.method(CodemodeSandbox.prototype, "execute");
    const requests = [];
    const result = await analyst(t, messages => {
        requests.push(messages.at(-1));
        return script('text("record")');
    });
    assert.equal(result.isError, true);
    assert.equal(sandbox.mock.callCount(), requests.length - 1);
    assert.equal(result.details.turns, requests.length);
    assert.equal(result.details.model, "test/analyst");
    assert.equal(result.details.submissionAttempts, 0);
    assert.equal(result.details.lastValidationError, null);
    assert.match(result.content[0].text, /no session_answer|without.*session_answer/i);
    assert.match(requests[0].content[0].text, new RegExp("turn limit: " + requests.length, "i"));
    assert.match(requests.at(-2).content[1].text, /2 turns.*correct/i);
    assert.equal(requests.at(-1).content[0].text, "record");
    assert.match(requests.at(-1).content[1].text, /1 turn.*session_answer/i);
});

test("exhaustion reports rejected submissions and the last error without returning unverified text", async t => {
    let attempts = 0;
    let finalReminder;
    const result = await analyst(t, messages => {
        if (messages.length > 1) finalReminder = messages.at(-1).content[1]?.text;
        attempts++;
        if (attempts === 1) return answer("Wait.", [{ ...opening, role: "assistant" }]);
        return answer('They said "invented text".', [{ ...opening, quote: "bad quote" }]);
    });
    assert.equal(result.isError, true);
    assert.match(finalReminder, /1 turn.*session_answer/i);
    assert.equal(result.details.submissionAttempts, attempts);
    assert.equal(result.details.turns, attempts);
    assert.match(result.details.lastValidationError, /evidence\[0\].*quote/i);
    assert.doesNotMatch(result.details.lastValidationError, /role/i);
    assert.match(result.content[0].text, /rejected/i);
    assert.doesNotMatch(JSON.stringify(result), /invented text|bad quote/);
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
    let thinkingLevel;
    const result = await analyst(t, (_messages, options) => {
        thinkingLevel = options.reasoning ?? "off";
        return fauxAssistantMessage([], { stopReason: "error", errorMessage: "Analyst unavailable" });
    });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /Analyst unavailable/);
    assert.equal(result.details.thinkingLevel, thinkingLevel);
    assert.equal(result.details.model, "test/analyst");
    assert.equal(result.details.turns, 1);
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
    assert.equal(result.details.turns, 0);
});

test("cancelling during a script stops the investigation before the next request", async (t) => {
    const controller = new AbortController();
    const result = await analyst(t, (messages) => {
        assert.equal(messages.length, 1);
        setImmediate(() => controller.abort(new Error("Script cancelled")));
        return script("return await tools.session_entries({})");
    }, { signal: controller.signal });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /Script cancelled/);
    assert.equal(result.details.turns, 1);
    assert.equal(result.details.submissionAttempts, 0);
});

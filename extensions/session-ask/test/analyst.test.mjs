import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { discoverAndLoadExtensions, SessionManager } from "@earendil-works/pi-coding-agent";

async function analyst(t, reply, { headerType = "session", signal, history = [] } = {}) {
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
    return tool.execute("ask", { question: "What did the user say in entry ba5eba11?", sessionPath: path }, signal, undefined, ctx);
}

test("the registered analyst can find a compaction cue by Pi entry ID", async (t) => {
    let effort;
    const result = await analyst(t, (messages, options) => {
        effort = options.reasoning ?? "off";
        if (messages.length === 1) {
            return fauxAssistantMessage(fauxToolCall("session_search", { query: "ba5eba11" }), { stopReason: "toolUse" });
        }
        return fauxAssistantMessage(messages.at(-1).content[0].text);
    });
    assert.match(result.content[0].text, /Wait for finance\./);
    assert.ok(result.content[0].text.includes(`thinking=${effort}`));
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
        return fauxAssistantMessage(messages.at(-1).content[0].text);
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
        return fauxAssistantMessage(reply.content[0].text);
    });
    assert.match(result.content[0].text, /exec_command/);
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

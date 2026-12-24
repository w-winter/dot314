import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const [sdk, ai, pcc] = process.argv.slice(2);
const { createAgentSession, createCodemodeExtension, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } = await import(sdk);
const { contentText, fauxAssistantMessage, fauxProvider, fauxToolCall, getCurrentTools } = await import(ai);
const cwd = process.cwd();
const agentDir = process.env.PI_CODING_AGENT_DIR;
const mode = pcc ? "exec" : "codemode";
const extension = resolve(import.meta.dirname, "../index.ts");
if (pcc) {
    writeFileSync(join(agentDir, "pi-codex-conversion.json"), JSON.stringify({ scope: { mode: "all" }, notebook: { enabled: true } }));
    mkdirSync(".pi");
    writeFileSync(".pi/notebook.ts", "async function readFromNotebook(entryId: string) { return await tools.session_read({ entryId }) }\n");
}

const faux = fauxProvider();
const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, "test-auth.json"), modelsPath: null, refreshOnCreate: false });
modelRuntime.registerNativeProvider(faux.provider);
const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false }, retry: { enabled: false }, defaultTools: pcc ? [] : ["+codemode"],
}, { projectTrusted: true });
const sessionManager = SessionManager.inMemory(cwd);
const entryId = sessionManager.appendMessage({ role: "user", content: "blue river", timestamp: Date.now() });
const resourceLoader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager,
    additionalExtensionPaths: pcc ? [pcc, extension] : [extension],
    extensionFactories: [
        ...(pcc ? [] : [createCodemodeExtension()]),
        pi => pi.on("tool_call", event => {
            if (event.parentToolCallId && event.toolName === "session_read" && event.input.entryId === "denied") {
                return { block: true, reason: "Blocked by the test hook" };
            }
        }),
    ],
    noExtensions: true, noSkills: true, noPromptTemplates: true, noContextFiles: true, noThemes: true,
});
await resourceLoader.reload();
assert.deepEqual(resourceLoader.getExtensions().errors, []);
const { session } = await createAgentSession({
    cwd, agentDir, resourceLoader, model: faux.getModel(), modelRuntime, sessionManager, settingsManager, thinkingLevel: "off",
});
const call = (name, args) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
const answer = call("session_answer", { answer: "Blue.", evidence: [{ entryId, role: "user", quote: "blue river" }], uncertainties: [] });
const done = fauxAssistantMessage("Done");
const result = name => sessionManager.getBranch().findLast(e => e.message?.toolName === name)?.message;
try {
    await session.bindExtensions({});
    const code = [
        'const id = "' + entryId + '";',
        "text(await tools.session_read({ entryId: id }));",
        pcc ? 'text("Notebook: " + await readFromNotebook(id));' : "",
        "text(await tools.session_lineage({}));",
        'for (const entryId of ["missing", "denied"]) {',
        '    try { await tools.session_read({ entryId }); } catch (e) { text("Caught: " + e.message); }',
        "}",
        'text(await tools.session_ask({ question: "What color was the river?" }));',
    ].join("\n");
    faux.setResponses([call(mode, { code }), answer, done]);
    await session.prompt("Read the river message and check its source.");
    const reply = result(mode);
    const output = contentText(reply.content);
    assert.ok(!reply.isError, output);
    assert.match(output, /offset=0\s+blue river/);
    if (pcc) assert.match(output, /Notebook: .*offset=0\s+blue river/);
    assert.match(output, /Generation: 1/);
    assert.match(output, /Caught: .*No readable entry/);
    assert.match(output, /Caught: .*Blocked by the test hook/);
    assert.match(output, /Blue\./);
    assert.ok(reply.nestedCalls.calls.some(c => c.name === "session_ask" && c.status === "ok"));
    assert.ok(reply.usage.totalTokens > 0);

    if (pcc) {
        const analystDelayMs = 50;
        const respond = async context => {
            if (getCurrentTools(context.messages).some(tool => tool.name === "session_answer")) {
                await delay(analystDelayMs);
                return answer;
            }
            const cell = result("exec").details;
            return call("wait", { cell_id: cell.cellId });
        };
        const slow = '// @exec: {"yield_time_ms": 0}\ntext(await tools.session_ask({ question: "What color?" }));';
        faux.setResponses([call("exec", { code: slow }), respond, respond, done]);
        await session.prompt("Wait for the analyst.");
        assert.equal(result("exec").details.status, "yielded");
        assert.match(contentText(result("wait").content), /Blue\.[\s\S]*blue river/);
    }
} finally {
    session.dispose();
}

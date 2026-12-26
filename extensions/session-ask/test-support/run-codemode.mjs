import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const [sdk, ai, discovery, pcc, codeMode] = process.argv.slice(2);
const { createAgentSession, createCodemodeExtension, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } = await import(sdk);
const { contentText, fauxAssistantMessage, fauxProvider, fauxToolCall, getCurrentSystemPrompt, getCurrentTools } = await import(ai);
const cwd = process.cwd();
const agentDir = process.env.PI_CODING_AGENT_DIR;
const mode = pcc ? "exec" : "codemode";
const extension = resolve(import.meta.dirname, "../index.ts");
const filterPages = [
    "async function findRiver(sessionPath) {",
    "    let cursor, pages = 0;",
    "    const matches = [];",
    "    do {",
    "        const page = await tools.session_intent({ sessionPath, maxChars: 900, cursor });",
    "        pages++;",
    "        for (const m of page.messages) if (m.text.includes('river')) matches.push([m.entryId, pages]);",
    "        cursor = page.nextCursor;",
    "    } while (cursor);",
    "    return matches;",
    "}",
].join("\n");
if (pcc) {
    writeFileSync(join(agentDir, "pi-codex-conversion.json"), JSON.stringify({ scope: { mode: "all" }, notebook: { enabled: true } }));
    mkdirSync(".pi");
    writeFileSync(".pi/notebook.ts", "async function readFromNotebook(entryId: string) { return (await tools.session_entries({ entryId })).entries[0].text }\n" + filterPages);
}

const faux = fauxProvider();
const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, "test-auth.json"), modelsPath: null, refreshOnCreate: false });
modelRuntime.registerNativeProvider(faux.provider);
const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false }, retry: { enabled: false }, defaultTools: pcc ? [] : ["+codemode"],
}, { projectTrusted: true });
const parent = SessionManager.inMemory(cwd);
const add = content => parent.appendMessage({ role: "user", content, timestamp: Date.now() });
add("Start here");
const match = add("Find the river crossing");
for (let i = 0; i < 6; i++) add("unrelated material ".repeat(20));
const body = "brief ".repeat(8500);
parent.appendCompaction(body, match, 100);
const sessionPath = join(cwd, "parent.jsonl");
writeFileSync(sessionPath, [parent.getHeader(), ...parent.getEntries()].map(e => JSON.stringify(e)).join("\n"));
const sessionManager = SessionManager.inMemory(cwd, { parentSession: sessionPath });
const entryId = sessionManager.appendMessage({ role: "user", content: "blue river", timestamp: Date.now() });
const resourceLoader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager,
    additionalExtensionPaths: pcc ? [pcc, extension] : [extension],
    extensionFactories: [
        ...(pcc ? [] : [createCodemodeExtension({ mode: codeMode })]),
        pi => pi.on("tool_call", event => {
            if (event.parentToolCallId && (
                (event.toolName === "session_entries" && event.input.entryId === "denied") ||
                (event.toolName === "session_intent" && event.input.atEntryId === "denied")
            )) {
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
async function promptForTurn() {
    let prompt;
    faux.setResponses([context => {
        prompt = getCurrentSystemPrompt(context.messages);
        if (codeMode === "only" || pcc) assert.ok(!getCurrentTools(context.messages).some(t => t.name === "session_entries"));
        return done;
    }]);
    await session.prompt("Continue.");
    return prompt;
}
try {
    await session.bindExtensions({});
    const fresh = await promptForTurn();
    assert.ok(fresh.includes(sessionPath));
    assert.doesNotMatch(fresh, /<session_history>/);
    sessionManager.appendCompaction("Earlier work", sessionManager.getLeafId(), 100);
    const compacted = await promptForTurn();
    assert.match(compacted, /<session_history>[^]*?session_entries/);
    if (!pcc && codeMode !== "only") {
        const active = session.getActiveToolNames();
        session.setActiveToolsByName(active.filter(t => !t.startsWith("session_")));
        const disabled = await promptForTurn();
        assert.ok(!disabled.includes(sessionPath));
        assert.doesNotMatch(disabled, /<session_history>/);
        session.setActiveToolsByName(active);
        faux.setResponses([call("session_intent", { sessionPath, maxChars: 900 }), done]);
        await session.prompt("Read user messages directly.");
        const direct = result("session_intent");
        assert.ok(!direct.isError, contentText(direct.content));
        assert.match(contentText(direct.content), /Start here/);
        assert.match(contentText(direct.content), /nextCursor/);
    }
    const intentCode = [
        pcc ? "" : filterPages,
        "const sessionPath = " + JSON.stringify(sessionPath) + ";",
        "const help = " + discovery + ";",
        'const args = { sessionPath, part: "summary", maxChars: 45000 };',
        "const first = await tools.session_intent(args);",
        "const last = await tools.session_intent({ ...args, cursor: first.nextCursor });",
        "const matches = await findRiver(sessionPath);",
        'text("matches=" + JSON.stringify(matches));',
        'text("summary=" + (first.text + last.text).length);',
        'text("guidance=" + (help.includes("maxChars: 45000") && help.includes("cursor: nextCursor") && help.includes("emit only matches")));',
        'try { await tools.session_intent({ atEntryId: "denied" }); } catch (e) { text(e.message); }',
    ].join("\n");
    faux.setResponses([call(mode, { code: intentCode }), done]);
    await session.prompt("Find the river in the parent and check the length of its brief.");
    const filtered = contentText(result(mode).content);
    assert.ok(!result(mode).isError, filtered);
    const matches = JSON.parse(/matches=(\[.*\])/.exec(filtered)[1]);
    assert.deepEqual(matches.map(([id]) => id), [match]);
    assert.ok(matches[0][1] > 1);
    assert.ok(filtered.includes("summary=" + body.length), filtered);
    assert.match(filtered, /guidance=true/);
    assert.match(filtered, /Blocked by the test hook/);
    assert.doesNotMatch(filtered, /unrelated material/);

    const code = [
        'const id = "' + entryId + '";',
        "text((await tools.session_entries({ entryId: id })).entries[0].text);",
        'const hits = await tools.session_entries({ roles: ["user"], keywords: "BLUE riv*", limit: 1 });',
        'text("hit=" + hits.entries[0].entryId);',
        'const batch = await tools.session_entries({entryIds: [id], around: 1, roles: ["user"]});',
        'text("context=" + batch.entries[0].text);',
        pcc ? 'text("Notebook: " + await readFromNotebook(id));' : "",
        "text(await tools.session_lineage({}));",
        'for (const entryId of ["missing", "denied"]) {',
        '    try { await tools.session_entries({ entryId }); } catch (e) { text("Caught: " + e.message); }',
        "}",
        'text(await tools.session_ask({ question: "What color was the river?" }));',
    ].join("\n");
    faux.setResponses([
        call(mode, { code }),
        call("codemode", { code: 'return (await tools.session_entries({query: "blue river", roles: ["user"]})).entries.map(e => e.entryId)' }),
        context => {
            assert.deepEqual(JSON.parse(contentText(context.messages.at(-1).content)), [entryId]);
            return answer;
        },
        done,
    ]);
    await session.prompt("Read the river message and check its source.");
    const reply = result(mode);
    const output = contentText(reply.content);
    assert.ok(!reply.isError, output);
    assert.match(output, /blue river/);
    assert.ok(output.includes("hit=" + entryId));
    assert.match(output, /context=blue river/);
    if (pcc) assert.match(output, /Notebook: blue river/);
    assert.match(output, /Generation: 2/);
    assert.match(output, /Caught: .*Not in this session: missing/);
    assert.match(output, /Caught: .*Blocked by the test hook/);
    assert.match(output, /Blue\./);
    assert.ok(reply.nestedCalls.calls.some(c => c.name === "session_ask" && c.status === "ok"));
    assert.ok(reply.usage.totalTokens > 0);

    if (pcc) {
        // A zero deadline can fire before the nested call starts, which PCC treats as a stalled script.
        const yieldMs = 50;
        const respond = async context => {
            if (getCurrentTools(context.messages).some(tool => tool.name === "session_answer")) {
                await delay(yieldMs);
                return answer;
            }
            const cell = result("exec").details;
            return call("wait", { cell_id: cell.cellId });
        };
        const slow = `// @exec: {"yield_time_ms": ${yieldMs}}\ntext(await tools.session_ask({ question: "What color?" }));`;
        faux.setResponses([call("exec", { code: slow }), respond, respond, done]);
        await session.prompt("Wait for the analyst.");
        assert.equal(result("exec").details.status, "yielded");
        assert.match(contentText(result("wait").content), /Blue\.[\s\S]*blue river/);
    }

    // Abort after session_intent has started walking the history, so Pi's own preflight cannot stop the call.
    let aborted;
    let cancelled;
    const getBranch = sessionManager.getBranch.bind(sessionManager);
    sessionManager.getBranch = fromId => {
        if (fromId === entryId) aborted ??= session.abort();
        return getBranch(fromId);
    };
    session.subscribe(event => {
        if (event.type === "tool_execution_end" && event.toolName === "session_intent") cancelled = event;
    });
    faux.setResponses([call(mode, { code: "text(await tools.session_intent({ atEntryId: " + JSON.stringify(entryId) + " }));" })]);
    await session.prompt("Cancel while reading.");
    await aborted;
    assert.ok(aborted && cancelled?.parentToolCallId);
    assert.equal(cancelled.isError, true);
    assert.match(contentText(cancelled.result.content), /Error reading session intent: .*abort/i);
    assert.equal(cancelled.result.structuredContent, undefined);
} finally {
    session.dispose();
}

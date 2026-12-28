// Drive task-store inside a real Pi session with a fake model. Arguments: SDK module, AI module, discovery expression, optional PCC entry point.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { Store } from "../store.ts";

const [sdk, ai, discovery, pcc] = process.argv.slice(2);
const { createAgentSession, createCodemodeExtension, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } = await import(sdk);
const { contentText, fauxAssistantMessage, fauxProvider, fauxToolCall, getCurrentSystemPrompt } = await import(ai);
const cwd = process.cwd();
const agentDir = process.env.PI_CODING_AGENT_DIR;
const mode = pcc ? "exec" : "codemode";
const extension = resolve(import.meta.dirname, "../index.ts");
const findTitles = "async function findTitles(query) { return (await tools.tasks({ action: 'find', query })).items.map(i => i.id + ' ' + i.title); }";
if (pcc) {
    writeFileSync(join(agentDir, "pi-codex-conversion.json"), JSON.stringify({ scope: { mode: "all" }, notebook: { enabled: true } }));
    mkdirSync(".pi");
    writeFileSync(".pi/notebook.ts", findTitles.replace("(query)", "(query: string)"));
}

const faux = fauxProvider();
const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, "test-auth.json"), modelsPath: null, refreshOnCreate: false });
modelRuntime.registerNativeProvider(faux.provider);
const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false, keepRecentTokens: 1 }, retry: { enabled: false }, defaultTools: pcc ? [] : ["+codemode"],
}, { projectTrusted: true });
const sessionManager = SessionManager.inMemory(cwd);
const resourceLoader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager,
    additionalExtensionPaths: pcc ? [pcc, extension] : [extension],
    extensionFactories: [
        ...(pcc ? [] : [createCodemodeExtension()]),
        pi => pi.on("tool_call", event => {
            if (event.parentToolCallId && event.toolName === "tasks" && event.input.id === "T999") {
                return { block: true, reason: "Blocked by the test hook" };
            }
        }),
        pi => pi.on("session_before_compact", ({ preparation }) => ({
            compaction: { summary: "Brief", firstKeptEntryId: preparation.firstKeptEntryId, tokensBefore: preparation.tokensBefore },
        })),
    ],
    noExtensions: true, noSkills: true, noPromptTemplates: true, noContextFiles: true, noThemes: true,
});
await resourceLoader.reload();
assert.deepEqual(resourceLoader.getExtensions().errors, []);
const { session } = await createAgentSession({
    cwd, agentDir, resourceLoader, model: faux.getModel(), modelRuntime, sessionManager, settingsManager, thinkingLevel: "off",
});
const call = (name, args) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
const done = fauxAssistantMessage("Done");
const result = name => sessionManager.getBranch().findLast(e => e.message?.toolName === name)?.message;

/** The system prompt that a new turn sends to the model. */
async function nextPrompt() {
    let prompt;
    faux.setResponses([context => {
        prompt = getCurrentSystemPrompt(context.messages);
        return done;
    }]);
    await session.prompt("Continue.");
    return prompt;
}

const store = new Store(join(agentDir, "tasks.sqlite"));
try {
    await session.bindExtensions({});
    if (pcc) {
        // PCC lists deferred tools with only the opening of each description, so the usage rules must survive that cut.
        let listing;
        faux.setResponses([context => {
            listing = /- tasks: tools\.tasks\(args\)\\n(.*?)(?:\\n|")/.exec(JSON.stringify(context))?.[1];
            return done;
        }]);
        await session.prompt("Let's leave the cleanup for next week.");
        assert.match(listing, /explicitly defers[^]*done once verified/);
        assert.match(listing, /\brefs\b/);
    } else {
        faux.setResponses([call("tasks", { action: "create", title: "Direct call" }), done]);
        await session.prompt("Track this.");
        assert.match(contentText(result("tasks").content), /T1/);
    }
    const code = [
        pcc ? "" : findTitles,
        "const help = " + discovery + ";",
        'text("guidance=" + /task/i.test(help));',
        'const made = await tools.tasks({ action: "create", title: "River crossing", body: "secret body" });',
        'text("made=" + JSON.stringify(made));',
        'text("found=" + JSON.stringify(await findTitles("river")));',
        'const stale = await tools.tasks({ action: "update", id: made.id, expectedRevision: 9, status: "done" });',
        'text("stale=" + stale.outcome);',
        'const pinned = await tools.tasks({ action: "pin", id: made.id });',
        'text("pinned=" + pinned.pinned);',
        'for (const id of ["T998", "T999"]) try { await tools.tasks({ action: "get", id }); } catch (e) { text("caught=" + e.message); }',
    ].join("\n");
    faux.setResponses([call(mode, { code }), done]);
    await session.prompt("Track the river crossing.");
    const output = contentText(result(mode).content);
    assert.ok(!result(mode).isError, output);
    const { id, revision, pinned } = JSON.parse(/made=(\{.*\})/.exec(output)[1]);
    assert.equal(pinned, false);
    assert.ok(output.includes(`found=["${id} River crossing"]`), output);
    assert.match(output, /guidance=true/);
    assert.match(output, /stale=conflict/);
    assert.match(output, /pinned=true/);
    assert.match(output, /caught=.*There is no task T998/);
    assert.match(output, /caught=.*Blocked by the test hook/);

    assert.match(await nextPrompt(), /River crossing/);
    await session.compact();
    const compacted = await nextPrompt();
    assert.match(compacted, /River crossing/);
    assert.doesNotMatch(compacted, /secret body/);
    store.update(id, revision, { status: "done" });
    assert.doesNotMatch(await nextPrompt(), /River crossing/);
} finally {
    store.close();
    session.dispose();
}

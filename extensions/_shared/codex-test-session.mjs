import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";

const installed = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi/agent");
const sdk = join(execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim(), "@earendil-works/pi-coding-agent");
export const agentDir = realpathSync(mkdtempSync(join(tmpdir(), "pi-codex-")));
after(() => execFileSync("trash", [agentDir]));
process.env.HOME = agentDir;
process.env.PI_CODING_AGENT_DIR = agentDir;
process.env.PI_OFFLINE = "1";

export const cwd = join(agentDir, "work");
export const extensions = join(agentDir, "extensions");
mkdirSync(cwd);
mkdirSync(extensions);
const packages = "npm/node_modules/@howaboua";
mkdirSync(join(agentDir, packages), { recursive: true });
symlinkSync(join(installed, packages, "pi-codex-conversion"), join(agentDir, packages, "pi-codex-conversion"));
symlinkSync(import.meta.dirname, join(extensions, "_shared"));

export function linkInstalled(name) {
    symlinkSync(join(installed, "extensions", name), join(extensions, name));
}

export async function startCodex(t, extensionPaths) {
    const { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } =
        await import(join(sdk, "dist/index.js"));
    const { fauxProvider, fauxAssistantMessage, fauxToolCall } =
        await import(join(sdk, "node_modules/@earendil-works/pi-ai/dist/index.js"));
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({
        packages: ["npm:@howaboua/pi-codex-conversion"],
        extensions: extensionPaths,
    }));
    const settingsManager = SettingsManager.create(cwd, agentDir);
    const codex = fauxProvider({
        provider: "openai-codex", api: "openai-codex-responses", models: [{ id: "gpt-6.3-astra", reasoning: true }],
    });
    const modelRuntime = await ModelRuntime.create({ modelsPath: null, refreshOnCreate: false });
    modelRuntime.registerNativeProvider(codex.provider);
    const resourceLoader = new DefaultResourceLoader({ cwd, agentDir, settingsManager, noContextFiles: true });
    await resourceLoader.reload();
    const { session, extensionsResult } = await createAgentSession({
        cwd, agentDir, settingsManager, resourceLoader, sessionManager: SessionManager.inMemory(cwd),
        modelRuntime, model: codex.getModel(),
    });
    const errors = [];
    t.after(async () => {
        await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
        session.dispose();
        await modelRuntime.dispose();
        assert.deepEqual(errors, []);
    });
    assert.deepEqual(extensionsResult.errors, []);
    await session.bindExtensions({
        onError: (event) => errors.push(event.error),
        commandContextActions: {
            waitForIdle: () => session.waitForIdle(),
            navigateTree: (id, options) => session.navigateTree(id, options),
        },
    });
    const cell = (code) => () => fauxAssistantMessage(fauxToolCall("exec", { code }), { stopReason: "toolUse" });
    const answer = (text) => () => fauxAssistantMessage(text);
    return { session, codex, cell, answer };
}

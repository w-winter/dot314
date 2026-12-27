import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, test } from "node:test";

const root = resolve(import.meta.dirname, "../..");
const extensions = join(root, "extensions");
const codex = join(root, "npm/node_modules/@howaboua");
const sdk = join(execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim(), "@earendil-works/pi-coding-agent");
const work = realpathSync(mkdtempSync(join(tmpdir(), "pi-astra-")));
process.env.HOME = work;
process.env.PI_CODING_AGENT_DIR = work;
process.env.PI_OFFLINE = "1";
after(() => execFileSync("trash", [work]));

const { createAgentSession, DefaultResourceLoader, initTheme, ModelRuntime, SessionManager } =
  await import(join(sdk, "dist/index.js"));
const { KeybindingsManager } = await import(join(sdk, "dist/core/keybindings.js"));
const { setKeybindings } = await import(join(sdk, "node_modules/@earendil-works/pi-tui/dist/index.js"));
const { createAssistantMessageEventStream } = await import(join(sdk, "node_modules/@earendil-works/pi-ai/dist/index.js"));
initTheme("dark", false);
const provider = "openai-codex";
const astra = "gpt-6.3-astra";
const sol = "gpt-6.1-sol";
const key = provider + "/" + astra;
const historyFile = join(work, "extensions/pi-model-sort.json");
mkdirSync(join(work, "extensions"));
writeFileSync(join(work, "models.json"), JSON.stringify({ providers: {
  [provider]: { models: [astra, sol].map(id => ({
    id, name: id, api: "openai-codex-responses", baseUrl: "https://example.invalid", reasoning: true,
    compat: { supportsMidConvoEffort: true },
    thinkingLevelMap: { off: null, minimal: id === astra ? "low" : null, xhigh: "xhigh", max: "max" },
  })) },
} }));
const prompts = join(work, ".pi/prompts");
mkdirSync(prompts, { recursive: true });
for (const [name, model, thinking] of [
  ["long", astra, "persistent"], ["brief", astra, "low"], ["wrong", sol, "persistent"], ["sol-low", sol, "low"],
]) {
  writeFileSync(join(prompts, name + ".md"), "---\nmodel: " + provider + "/" + model + "\nthinking: " + thinking + "\n---\n" + name);
}

function preference(model = astra) {
  return JSON.parse(readFileSync(historyFile, "utf8")).thinking[provider + "/" + model];
}

const childEnv = ["PI_SUBAGENT_SESSION", "PI_SUBAGENT_RUN", "PI_SUBAGENT_ID", "PI_SUBAGENT_LAUNCH_SETTINGS"];

async function start(t, {
  child = false,
  codexPackages = ["pi-codex-conversion", "pi-codex-provider"],
  localExtensions = ["pi-model-sort", "reverse-thinking.ts", "pi-prompt-template-model"],
  sessionManager = child ? SessionManager.create(work, join(work, "sessions")) : SessionManager.inMemory(work),
} = {}) {
  const agentDir = work;
  if (child) {
    process.env.PI_SUBAGENT_SESSION = sessionManager.getSessionFile();
    process.env.PI_SUBAGENT_RUN = JSON.stringify({ cli: "pi", runDir: work, outputAfter: 0 });
    process.env.PI_SUBAGENT_ID = "test-astra";
    process.env.PI_SUBAGENT_LAUNCH_SETTINGS = JSON.stringify({
      agentDir, cwd: work, agent: "worker", tools: null, deniedTools: [], systemPrompt: { mode: "none" },
    });
  }
  const modelRuntime = await ModelRuntime.create({ modelsPath: join(work, "models.json") });
  const model = modelRuntime.getModel(provider, astra);
  const errors = [];
  const requests = [];
  const resourceLoader = new DefaultResourceLoader({
    cwd: work, agentDir, noExtensions: true, noContextFiles: true,
    additionalExtensionPaths: [
      ...(child ? [join(extensions, "pi-interactive-subagents/pi-extension/subagents/subagent-done.ts")] : []),
      ...codexPackages.map(name => join(codex, name)),
      ...localExtensions.map(name => join(extensions, name)),
    ],
  });
  await resourceLoader.reload();
  const { session, extensionsResult } = await createAgentSession({
    cwd: work, agentDir, modelRuntime, model, thinkingLevel: "xhigh", resourceLoader,
    sessionManager,
  });
  assert.deepEqual(extensionsResult.errors, []);
  t.after(async () => {
    await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    session.dispose();
    modelRuntime.dispose();
    for (const name of childEnv) delete process.env[name];
    assert.deepEqual(errors, []);
  });

  modelRuntime.hasConfiguredAuth = () => true;
  modelRuntime.checkAuth = async () => ({ ok: true });
  modelRuntime.getAvailableSnapshot = () => modelRuntime.getModels(provider);
  const persistent = () => session.getActiveToolNames().includes("sleep");
  modelRuntime.streamSimple = (target, context, options) => {
    requests.push({ model: target.id, persistent: persistent(), thinking: options.reasoning });
    const stream = createAssistantMessageEventStream();
    const message = {
      role: "assistant", provider, api: target.api, model: target.id,
      content: [{ type: "text", text: "done" }], stopReason: "stop", timestamp: Date.now(),
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    };
    stream.push({ type: "done", reason: "stop", message });
    stream.end();
    return stream;
  };
  const notices = [];
  const inputs = new Set();
  const keybindings = KeybindingsManager.create(work);
  setKeybindings(keybindings);
  let editor = { handleInput() { session.cycleThinkingLevel(); } };
  const uiContext = {
    ...session.extensionRunner.createContext().ui,
    notify(text) { notices.push(text); },
    onTerminalInput(listener) { inputs.add(listener); return () => inputs.delete(listener); },
    getEditorComponent: () => () => editor,
    setEditorComponent(factory) { editor = factory({}, {}, keybindings); },
  };
  if (child) session.extensionRunner.setFlagValue("subagent-persistent", true);
  await session.bindExtensions({
    mode: "tui", uiContext, onError: error => errors.push(error),
    commandContextActions: { waitForIdle: () => session.waitForIdle() },
  });
  const reverse = session.extensionRunner.getShortcuts({}).get("shift+alt+tab");
  const cycle = async (direction = "forward") => {
    const data = direction === "back" ? "\x1b[9;4u" : "\x1b[Z";
    for (const listener of inputs) listener(data);
    if (direction === "back") await reverse.handler(session.extensionRunner.createContext());
    else editor.handleInput(data);
    await new Promise(resolve => setImmediate(resolve));
    return persistent() ? "persistent" : session.thinkingLevel;
  };
  return { session, cycle, persistent, requests, notices, errors, select: id => session.setModel(modelRuntime.getModel(provider, id)) };
}

test("Astra cycles in both directions, Sol stays fixed, and a fresh session restores the manual preference", async t => {
  await t.test("select and switch", async t => {
    const { session, cycle, persistent, select } = await start(t);
    assert.equal(await cycle(), "max");
    assert.equal(await cycle(), "persistent");
    assert.equal(preference(), "persistent");
    assert.equal(await cycle(), "low");
    assert.equal(await cycle("back"), "persistent");
    assert.equal(await cycle("back"), "max");
    assert.equal(preference(), "max");
    assert.equal(await cycle(), "persistent");
    await select(sol);
    assert.equal(persistent(), false);
    session.setThinkingLevel("max");
    assert.equal(await cycle(), "low");
    await select(astra);
    assert.equal(persistent(), true);
  });
  await t.test("restart", async t => {
    const { persistent, session } = await start(t);
    assert.equal(persistent(), true);
    await session.prompt("/persistent off");
    assert.equal(persistent(), false);
    assert.equal(preference(), session.thinkingLevel);
  });
});

test("templates override either mode for one run and reject Persistent on Sol", async t => {
  const { session, requests, persistent, notices, select } = await start(t);
  await session.prompt("/persistent on");
  await session.prompt("/brief");
  assert.deepEqual(requests, [{ model: astra, persistent: false, thinking: "low" }]);
  assert.equal(persistent(), true);
  assert.equal(preference(), "persistent");
  await session.prompt("/persistent off");
  const fixed = session.thinkingLevel;
  await select(sol);
  await session.prompt("/long");
  assert.equal(requests.length, 2);
  assert.equal(requests[1].persistent, true);
  assert.equal(session.model.id, sol);
  assert.equal(persistent(), false);
  assert.equal(preference(), fixed);
  await session.prompt("/chain-prompts long -> brief");
  assert.deepEqual(requests.slice(2).map(request => request.persistent), [true, false]);
  assert.equal(session.model.id, sol);
  assert.equal(preference(), fixed);
  await session.prompt("/wrong");
  assert.equal(requests.length, 4);
  assert.ok(notices.some(text => text.includes(key)));
});

test("without the Codex extensions, Astra cycles natively and a Persistent template sends nothing", async t => {
  const { session, cycle, requests, notices, errors } = await start(t, { codexPackages: [] });
  // An earlier session's Codex Provider can change this model's levels in the shared process.
  const [lowest] = session.getAvailableThinkingLevels();
  session.setThinkingLevel("max");
  assert.equal(await cycle(), lowest);
  assert.equal(await cycle("back"), "max");
  assert.ok(!notices.some(text => text.includes("Persistent")));
  await session.prompt("/brief");
  assert.deepEqual(requests, [{ model: astra, persistent: false, thinking: "low" }]);
  await session.prompt("/long");
  assert.equal(requests.length, 1);
  assert.match(errors.splice(0).map(({ error }) => error).join("\n"), /Pi Codex Provider/);
});

test("a template cannot replace the saved level of the model it temporarily switches to", async t => {
  writeFileSync(historyFile, JSON.stringify({ lastUsed: {}, thinking: { [provider + "/" + sol]: "medium" } }));
  const { session, requests, select } = await start(t, { codexPackages: ["pi-codex-provider"] });
  await session.prompt("/sol-low");
  assert.deepEqual(requests, [{ model: sol, persistent: false, thinking: "low" }]);
  assert.equal(session.model.id, astra);
  assert.equal(preference(sol), "medium");
  await select(sol);
  assert.equal(session.thinkingLevel, "medium");
});

test("fixed thinking works after reopening a Persistent session without the Codex extensions", async t => {
  writeFileSync(historyFile, JSON.stringify({ lastUsed: {}, thinking: {} }));
  const sessionManager = SessionManager.create(work, join(work, "sessions"));
  await t.test("save", async t => {
    const { session, persistent } = await start(t, { sessionManager });
    await session.prompt("/persistent on");
    await session.prompt("initial task");
    assert.equal(persistent(), true);
    assert.equal(preference(), "persistent");
  });
  await t.test("reopen", async t => {
    const { session, requests, select } = await start(t, {
      sessionManager: SessionManager.open(sessionManager.getSessionFile()), codexPackages: [],
    });
    await session.prompt("/brief");
    assert.deepEqual(requests, [{ model: astra, persistent: false, thinking: "low" }]);
    await select(sol);
    await select(astra);
    assert.equal(preference(), "persistent");
  });
});

test("a standalone template limits Persistent to the Astra step and restores the original mode", async t => {
  const { session, requests, persistent } = await start(t, { localExtensions: ["pi-prompt-template-model"] });
  await session.prompt("/chain-prompts long -> sol-low");
  assert.deepEqual(requests.map(({ model, persistent }) => [model, persistent]), [[astra, true], [sol, false]]);
  assert.equal(persistent(), false);
  await session.prompt("/persistent on");
  await session.prompt("/chain-prompts long -> sol-low");
  assert.deepEqual(requests.slice(2).map(({ model, persistent }) => [model, persistent]), [[astra, true], [sol, false]]);
  assert.equal(persistent(), true);
});

async function checkBusySwitch({ session, select, persistent }, prompt) {
  const started = Promise.withResolvers();
  const respond = session.modelRuntime.streamSimple;
  session.modelRuntime.streamSimple = async (target, context, options) => {
    started.resolve();
    await new Promise(resolve => options.signal.addEventListener("abort", resolve, { once: true }));
    return respond(target, context, options);
  };
  const task = session.prompt(prompt);
  await started.promise;
  try {
    assert.equal(persistent(), true);
    await assert.rejects(select(sol), /stop.*turn/i);
    assert.equal(session.model.id, astra);
  } finally {
    await session.abort();
    await task;
  }
}

test("an active Persistent turn cannot carry its mode to another model, and cancellation restores the session", async t => {
  writeFileSync(historyFile, JSON.stringify({ lastUsed: {}, thinking: { [key]: "medium" } }));
  const run = await start(t);
  await checkBusySwitch(run, "/long");
  assert.equal(run.persistent(), false);
  assert.equal(run.session.thinkingLevel, "medium");
  assert.equal(preference(), "medium");
});

test("a standalone template blocks switching away during a Persistent turn", async t => {
  const run = await start(t, { localExtensions: ["pi-prompt-template-model"] });
  await checkBusySwitch(run, "/long");
  assert.equal(run.persistent(), false);
});

test("a keyboard selection stays on Astra without pi-model-sort", async t => {
  const run = await start(t, { localExtensions: ["reverse-thinking.ts"] });
  assert.equal(await run.cycle(), "max");
  assert.equal(await run.cycle(), "persistent");
  await run.select(sol);
  assert.equal(run.persistent(), false);
  await run.session.prompt("/persistent on");
  await run.select(astra);
  await run.select(sol);
  assert.equal(run.persistent(), true);
});

test("returning to a Persistent branch after restart restores the Astra restriction", async t => {
  const localExtensions = ["reverse-thinking.ts"];
  const manager = SessionManager.create(work, join(work, "sessions"));
  let leaf;
  await t.test("save two turns with different modes", async t => {
    const { session, cycle } = await start(t, { localExtensions, sessionManager: manager });
    await cycle();
    await cycle();
    await session.prompt("first turn");
    leaf = manager.getLeafId();
    await cycle();
    await session.prompt("second turn");
  });
  const { session, persistent, select } = await start(t, {
    localExtensions, sessionManager: SessionManager.open(manager.getSessionFile()),
  });
  assert.equal(persistent(), false);
  await session.navigateTree(leaf, { summarize: false });
  assert.equal(persistent(), true);
  await select(sol);
  assert.equal(persistent(), false);
});

test("a queued template starts after the originating template restores the caller's model", async t => {
  const { session, requests, select, persistent } = await start(t);
  await session.prompt("/prompt-tool on");
  await select(sol);
  const tool = session.extensionRunner.getAllRegisteredTools().find(item => item.definition.name === "run-prompt");
  const respond = session.modelRuntime.streamSimple;
  session.modelRuntime.streamSimple = async (...args) => {
    if (!requests.length) await tool.definition.execute("call", { command: "brief" });
    return respond(...args);
  };
  await session.prompt("/long");
  assert.deepEqual(requests.map(({ model, persistent }) => [model, persistent]), [[astra, true], [astra, false]]);
  assert.equal(session.model.id, sol);
  assert.equal(persistent(), false);
});

test("Pi Codex Provider alone runs Persistent templates, children, and cycling without pi-model-sort", async t => {
  const options = { codexPackages: ["pi-codex-provider"], localExtensions: ["reverse-thinking.ts", "pi-prompt-template-model"] };
  await t.test("template", async t => {
    const { session, requests, persistent, select } = await start(t, options);
    await select(sol);
    await session.prompt("/long");
    assert.deepEqual(requests.map(({ model, persistent }) => [model, persistent]), [[astra, true]]);
    assert.equal(session.model.id, sol);
    assert.equal(persistent(), false);
  });
  await t.test("child", async t => {
    const { session, requests, cycle } = await start(t, { ...options, child: true });
    await session.prompt("child task");
    assert.deepEqual(requests.map(({ model, persistent }) => [model, persistent]), [[astra, true]]);
    assert.equal(await cycle(), "low");
    assert.equal(await cycle("back"), "persistent");
  });
});

test("a Persistent child can switch to a fixed model without pi-model-sort", async t => {
  const { session, select, requests } = await start(t, { child: true, localExtensions: [] });
  await session.prompt("child task");
  await select(sol);
  await session.prompt("follow-up");
  assert.deepEqual(requests.map(({ model, persistent }) => [model, persistent]), [[astra, true], [sol, false]]);
});

test("a child enables Persistent before its first request without saving it as the interactive default", async t => {
  writeFileSync(historyFile, JSON.stringify({ lastUsed: {}, thinking: { [key]: "medium" } }));
  const { session, requests, cycle, select, persistent } = await start(t, { child: true });
  await session.prompt("child task");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].persistent, true);
  await select(sol);
  assert.equal(persistent(), false);
  await select(astra);
  assert.equal(persistent(), true);
  session.setThinkingLevel("high");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(persistent(), false);
  await session.prompt("/persistent on");
  assert.equal(await cycle(), "low");
  assert.equal(await cycle("back"), "persistent");
  assert.equal(await cycle("back"), "max");
  assert.equal(preference(), "medium");

  const launch = session.sessionManager.getBranch().findLast(entry => entry.customType === "subagent-launch");
  session.sessionManager.appendCustomEntry("subagent-launch", { ...launch.data, deniedTools: ["sleep"] });
  await session.extensionRunner.emit({ type: "session_tree" });
  await session.prompt("/persistent on");
  assert.equal(session.sessionManager.getBranch().findLast(entry => entry.customType === "codex-persistent").data.enabled, true);
  assert.equal(session.getActiveToolNames().includes("sleep"), false);
});

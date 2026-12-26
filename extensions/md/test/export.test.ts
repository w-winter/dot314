import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SessionManager, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

// The export directory is resolved from HOME when the extension loads.
const home = mkdtempSync(join(tmpdir(), "md-export-"));
process.env.HOME = home;
test.after(() => rmSync(home, { recursive: true, force: true }));
const { parseMdConfig, registerMdCommand } = await import("../index.ts");

const usage = {
  input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function createSession() {
  const session = SessionManager.create(home, join(home, "sessions"));
  type AssistantMessage = Extract<Parameters<typeof session.appendMessage>[0], { role: "assistant" }>;
  const reply = (model: string, content: AssistantMessage["content"]) =>
    session.appendMessage({
      role: "assistant", content, api: "x", provider: "example", model, usage, stopReason: "stop", timestamp: 1,
    });
  session.appendMessage({ role: "user", content: "Q1", timestamp: 1 });
  reply("model-a", [{ type: "text", text: "A1\n\n---\n\nuser:\n\nquoted" }]);
  session.appendMessage({ role: "user", content: "Q2", timestamp: 1 });
  reply("model-b", [
    { type: "text", text: "Checking" },
    { type: "toolCall", id: "call", name: "bash", arguments: { command: "ls missing" } },
  ]);
  session.appendMessage({
    role: "toolResult", toolCallId: "call", toolName: "bash", isError: true, timestamp: 1,
    content: [{ type: "text", text: "not found" }],
  });
  reply("model-b", [{ type: "text", text: "A2" }]);
  return session;
}

async function exportMessages(args: string, showModelNames: boolean): Promise<string> {
  const handlers: Array<Parameters<ExtensionAPI["registerCommand"]>[1]["handler"]> = [];
  const api: Pick<ExtensionAPI, "registerCommand"> = {
    registerCommand: (_name, command) => handlers.push(command.handler),
  };
  // SAFETY: registerMdCommand uses only registerCommand.
  registerMdCommand(api as ExtensionAPI, { showModelNames });
  const notices: string[] = [];
  const ui: Pick<ExtensionCommandContext["ui"], "select" | "notify"> = {
    select: async (_title, choices) => choices.find((choice) => choice.startsWith("Save")),
    notify: (message) => {
      notices.push(message);
    },
  };
  // SAFETY: the md command calls only select and notify.
  const commandUi = ui as ExtensionCommandContext["ui"];
  const ctx: Pick<ExtensionCommandContext, "sessionManager" | "ui"> = {
    sessionManager: createSession(),
    ui: commandUi,
  };
  // SAFETY: the md command reads only the session manager and ui.
  await handlers[0]?.(args, ctx as ExtensionCommandContext);
  const outputDir = join(home, ".pi", "agent", "pi-sessions-extracted");
  const [file] = readdirSync(outputDir);
  assert.ok(file, notices.join("\n"));
  const content = readFileSync(join(outputDir, file), "utf8");
  rmSync(outputDir, { recursive: true });
  assert.match(content, /^PI SESSION \(processed\)\n/);
  return content.slice(content.indexOf("\n\n---\n\n"));
}

const FIRST_REPLY = "A1\n\n---\n\nuser:\n\nquoted";

test("branch and full-file exports separate and label every message", async () => {
  for (const args of ["", "all"]) {
    assert.equal(
      await exportMessages(args, false),
      `\n\n---\n\nuser:\n\nQ1\n\n---\n\nassistant:\n\n${FIRST_REPLY}\n\n---\n\nuser:\n\nQ2\n\n---\n\nassistant:\n\nChecking\n\n---\n\nassistant:\n\nA2\n`,
    );
    assert.equal(
      await exportMessages(args, true),
      `\n\n---\n\nuser:\n\nQ1\n\n---\n\nmodel-a:\n\n${FIRST_REPLY}\n\n---\n\nuser:\n\nQ2\n\n---\n\nmodel-b:\n\nChecking\n\n---\n\nmodel-b:\n\nA2\n`,
    );
  }
});

test("turn limits count user messages and tool output names its command and failure", async () => {
  assert.equal(
    await exportMessages("tc 1", true),
    "\n\n---\n\nuser:\n\nQ2\n\n---\n\nmodel-b:\n\nChecking\n[tool:bash] ls missing\n\n---\n\nbash output (error):\n\nls missing\n\nnot found\n\n---\n\nmodel-b:\n\nA2\n",
  );
});

test("config defaults to role labels and rejects invalid values", () => {
  assert.deepEqual(parseMdConfig("{}"), { showModelNames: false });
  assert.deepEqual(parseMdConfig('{"showModelNames": true}'), { showModelNames: true });
  for (const json of ["null", "[]", '{"showModelNames": "yes"}']) {
    assert.throws(() => parseMdConfig(json), /md config/);
  }
});

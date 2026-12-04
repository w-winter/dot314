import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  discoverAndLoadExtensions,
  type BeforeAgentStartEvent,
  type ExtensionEvent,
  type ToolCallEvent,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { getParentRegistryPath, loadParentRegistry } from "../state.ts";

async function createSession(dir: string, sessionId: string, toolNames: string[], sessionDir = dir) {
  const sessionFile = join(dir, `${sessionId}.jsonl`);
  writeFileSync(sessionFile, `${JSON.stringify({ type: "session", version: 3, id: sessionId })}\n`);
  const ctx = {
    cwd: dir,
    sessionManager: {
      getSessionId: () => sessionId,
      getSessionDir: () => sessionDir,
      getSessionFile: () => sessionFile,
    },
  };
  const loaded = await discoverAndLoadExtensions(
    [fileURLToPath(new URL("../index.ts", import.meta.url))], dir, dir,
  );
  assert.deepEqual(loaded.errors, []);
  assert.equal(loaded.extensions.length, 1);
  loaded.runtime.getSessionName = () => "Shared display name";
  loaded.runtime.getAllTools = () => toolNames.map((name) => ({
    name,
    description: name,
    parameters: Type.Object({}),
    exposure: "direct",
    sourceInfo: { path: "<test>", source: "sdk", scope: "temporary", origin: "top-level" },
  }));

  return {
    sessionFile,
    async emit(event: ExtensionEvent) {
      for (const handler of loaded.extensions[0].handlers.get(event.type) ?? []) await handler(event, ctx);
    },
  };
}

test("child guidance addresses the current parent by ID through launch and resume", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "subagent-parent-hint-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const firstParentId = "01a223a5-1423-74a2-9e7e-ca585e9639a4";
  const nextParentId = "01a223a0-960a-7485-b583-679fa12cdfa8";
  const firstParent = await createSession(dir, firstParentId, ["subagent"]);
  const nextParent = await createSession(dir, nextParentId, ["subagent_resume"]);
  const child = await createSession(dir, "child", ["exec", "intercom"]);
  await firstParent.emit({ type: "session_start", reason: "startup" });
  await nextParent.emit({ type: "session_start", reason: "startup" });
  await child.emit({ type: "session_start", reason: "startup" });

  const sections: Record<string, string> = {};
  const beforeStart: BeforeAgentStartEvent = {
    type: "before_agent_start",
    prompt: "Report to the parent",
    systemPrompt: "",
    systemPromptOptions: {
      cwd: dir, sections, selectedTools: [], hiddenTools: [], toolSnippets: {}, toolGuidelines: {},
      promptGuidelines: [], appendSystemPrompt: "", contextFiles: [], skills: [],
    },
  };
  await child.emit(beforeStart);
  assert.equal(sections.subagent_bridge, undefined);

  await firstParent.emit({
    type: "tool_result",
    toolName: "subagent",
    toolCallId: "launch-child",
    input: { name: "Worker" },
    content: [],
    isError: false,
    details: { status: "started", sessionFile: child.sessionFile, name: "Worker" },
  });

  async function checkParent(expectedId: string) {
    await child.emit(beforeStart);
    const hint = sections.subagent_bridge;
    assert.ok(hint.includes(`to: ${JSON.stringify(expectedId)}`), hint);
    assert.ok(!hint.includes("@parent"), "Code Mode calls need the ID, not a tool_call alias");
    assert.ok(!hint.includes("Shared display name"), "parent display names can be ambiguous");
  }
  await checkParent(firstParentId);

  const resume: ToolCallEvent = {
    type: "tool_call",
    toolName: "subagent_resume",
    toolCallId: "resume-child",
    input: { sessionPath: child.sessionFile, name: "Worker" },
  };
  await nextParent.emit(resume);
  await checkParent(nextParentId);
  await nextParent.emit({ ...resume, type: "tool_result", content: [], details: {}, isError: true });
  await checkParent(firstParentId);

  await nextParent.emit(resume);
  await nextParent.emit({
    ...resume,
    type: "tool_result",
    content: [],
    isError: false,
    details: { status: "started", sessionPath: child.sessionFile, name: "Worker" },
  });
  await checkParent(nextParentId);
});

test("resumed sessions keep child handles beside their session file", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "subagent-session-directory-"));
  t.after(() => { execFileSync("trash", [dir]); });
  const parentId = "parent";
  const parent = await createSession(dir, parentId, ["subagent"]);
  const worker = await createSession(dir, "worker", []);
  await parent.emit({ type: "session_start", reason: "startup" });
  await parent.emit({
    type: "tool_result",
    toolName: "subagent",
    toolCallId: "launch-worker",
    input: { name: "Worker" },
    content: [],
    isError: false,
    details: { status: "started", sessionFile: worker.sessionFile, name: "Worker" },
  });

  const newSessionDir = join(dir, "new-sessions");
  const resumed = await createSession(dir, parentId, ["subagent", "subagent_resume", "intercom"], newSessionDir);
  await resumed.emit({ type: "session_start", reason: "startup" });
  await resumed.emit({ type: "turn_start", turnIndex: 0, timestamp: Date.now() });
  const resume = {
    type: "tool_call",
    toolName: "subagent_resume",
    toolCallId: "resume-worker",
    input: { sessionPath: "worker", name: "Resume" },
  } satisfies ToolCallEvent;
  await resumed.emit(resume);
  assert.equal(resume.input.sessionPath, worker.sessionFile);
  const message = {
    type: "tool_call",
    toolName: "intercom",
    toolCallId: "message-worker",
    input: { action: "send", to: "@worker", message: "Continue" },
  } satisfies ToolCallEvent;
  await resumed.emit(message);
  assert.equal(message.input.to, "subagent-chat-worker");

  const scout = await createSession(dir, "scout", []);
  await resumed.emit({
    type: "tool_result",
    toolName: "subagent",
    toolCallId: "launch-scout",
    input: { name: "Scout" },
    content: [],
    isError: false,
    details: { status: "started", sessionFile: scout.sessionFile, name: "Scout" },
  });
  const registry = loadParentRegistry(getParentRegistryPath(dir, parentId));
  assert.deepEqual(registry?.entries.map((entry) => entry.handle), ["worker", "scout"]);
});

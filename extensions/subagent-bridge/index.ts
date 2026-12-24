import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname } from "node:path";

import { isToolCallEventType, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Check } from "typebox/value";

import { loadConfig, type SubagentBridgeConfig } from "./config.ts";
import {
  buildHint,
  deleteChildLink,
  getParentRegistryPath,
  loadChildLink,
  loadParentRegistry,
  readSessionHeader,
  saveChildLink,
  saveParentRegistry,
  allocateHandle,
  looksLikeSessionPath,
  type ChildLink,
  type ParentRegistry,
  type ParentRegistryEntry,
} from "./state.ts";

interface RuntimeState {
  currentSessionId?: string;
  currentSessionFile?: string;
  registryPath?: string;
  registry: ParentRegistry | null;
  pendingResumeRollbacks: Map<string, PreviousChildLinkSnapshot>;
  agentStarted: boolean;
  userTookOver: boolean;
}

interface PreviousChildLinkSnapshot {
  childSessionFile: string;
  previous: ChildLink | null;
}

interface SubagentLaunchDetails {
  status?: string;
  sessionFile?: string;
  name?: string;
}

const ResumedSession = Type.Object({
  status: Type.Literal("started"),
  sessionPath: Type.String(),
  name: Type.Optional(Type.String()),
});

interface SubagentResumeInput extends Record<string, unknown> {
  sessionPath: string;
  name?: string;
  message?: string;
}

interface SubagentInput extends Record<string, unknown> {
  name?: string;
}

interface IntercomInput extends Record<string, unknown> {
  action?: string;
  to?: string;
}

interface AssistantToolCall {
  name: string;
  arguments?: unknown;
}

interface AssistantTurn {
  role: "assistant";
  content: unknown[];
  stopReason?: unknown;
}

const DEFAULT_RESUME_NAME = "Resume";
const DEFAULT_DISPLAY_NAME = "subagent";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function createRuntimeState(): RuntimeState {
  return {
    registry: null,
    pendingResumeRollbacks: new Map(),
    agentStarted: false,
    userTookOver: false,
  };
}

function resetRuntimeState(state: RuntimeState): void {
  state.currentSessionId = undefined;
  state.currentSessionFile = undefined;
  state.registryPath = undefined;
  state.registry = null;
  state.pendingResumeRollbacks.clear();
  state.agentStarted = false;
  state.userTookOver = false;
}

function refreshRuntimeState(
  state: RuntimeState,
  ctx: {
    sessionManager: { getSessionId(): string; getSessionDir(): string; getSessionFile?(): string | undefined };
  },
): void {
  state.currentSessionId = ctx.sessionManager.getSessionId();
  state.currentSessionFile = ctx.sessionManager.getSessionFile?.() ?? process.env.PI_SUBAGENT_SESSION ?? undefined;
  state.registryPath = getParentRegistryPath(
    state.currentSessionFile ? dirname(state.currentSessionFile) : ctx.sessionManager.getSessionDir(),
    state.currentSessionId,
  );

  const loadedRegistry = loadParentRegistry(state.registryPath);
  state.registry = loadedRegistry?.parentSessionId === state.currentSessionId ? loadedRegistry : null;
}

function getCurrentSessionTarget(pi: ExtensionAPI, state: RuntimeState): string | undefined {
  if (!state.currentSessionId) return undefined;
  return pi.getSessionName()?.trim() || state.currentSessionId;
}

function ensureRegistry(pi: ExtensionAPI, state: RuntimeState): ParentRegistry | null {
  if (!state.currentSessionId || !state.registryPath) return null;
  if (state.registry) return state.registry;

  const parentTarget = getCurrentSessionTarget(pi, state);
  if (!parentTarget) return null;

  state.registry = {
    version: 1,
    parentSessionId: state.currentSessionId,
    parentTarget,
    entries: [],
  };
  return state.registry;
}

function saveRegistryIfAvailable(state: RuntimeState): void {
  if (!state.registryPath || !state.registry) return;
  saveParentRegistry(state.registryPath, state.registry);
}

function normalizeDisplayName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function normalizeResumeDisplayName(value: unknown): string | undefined {
  const trimmed = normalizeDisplayName(value);
  if (!trimmed || trimmed === DEFAULT_RESUME_NAME) return undefined;
  return trimmed;
}

function createCurrentChildLink(
  pi: ExtensionAPI,
  state: RuntimeState,
  childSessionFile: string,
  displayName: string,
  attachedAt: string,
): ChildLink | null {
  if (!state.currentSessionId) return null;

  const parentTarget = getCurrentSessionTarget(pi, state);
  if (!parentTarget) return null;

  return {
    version: 1,
    childSessionFile,
    displayName,
    parent: {
      sessionId: state.currentSessionId,
      target: parentTarget,
      attachedAt,
      ...(state.currentSessionFile ? { sessionFile: state.currentSessionFile } : {}),
    },
  };
}

function findRegistryEntryBySessionFile(state: RuntimeState, sessionFile: string): ParentRegistryEntry | undefined {
  return state.registry?.entries.find((entry) => entry.sessionFile === sessionFile);
}

function findRegistryEntryByHandle(state: RuntimeState, handle: string): ParentRegistryEntry | undefined {
  const lookup = handle.trim().toLowerCase();
  return state.registry?.entries.find((entry) => entry.handle.toLowerCase() === lookup);
}

function upsertRegistryEntry(
  pi: ExtensionAPI,
  state: RuntimeState,
  childSessionFile: string,
  displayName: string,
  attachedAt: string,
): void {
  const registry = ensureRegistry(pi, state);
  if (!registry) return;

  const parentTarget = getCurrentSessionTarget(pi, state);
  if (!parentTarget) return;

  const existingEntry = registry.entries.find((entry) => entry.sessionFile === childSessionFile);
  if (existingEntry) {
    existingEntry.lastAttachedAt = attachedAt;
    registry.parentTarget = parentTarget;
    saveRegistryIfAvailable(state);
    return;
  }

  registry.entries.push({
    handle: allocateHandle(displayName, registry.entries.map((entry) => entry.handle)),
    sessionFile: childSessionFile,
    displayName,
    createdAt: attachedAt,
    lastAttachedAt: attachedAt,
  });
  registry.parentTarget = parentTarget;
  saveRegistryIfAvailable(state);
}

function resolveResumeDisplayName(
  existingEntry: ParentRegistryEntry | undefined,
  existingChildLink: ChildLink | null,
  fallbackName: unknown,
): string {
  return existingEntry?.displayName
    ?? existingChildLink?.displayName
    ?? normalizeResumeDisplayName(fallbackName)
    ?? DEFAULT_DISPLAY_NAME;
}

function resolveLaunchDisplayName(existingEntry: ParentRegistryEntry | undefined, fallbackName: unknown): string {
  return existingEntry?.displayName ?? normalizeDisplayName(fallbackName) ?? DEFAULT_DISPLAY_NAME;
}

function resolveCurrentChildSessionFile(state: RuntimeState): string | undefined {
  return state.currentSessionFile ?? process.env.PI_SUBAGENT_SESSION ?? undefined;
}

function resolveChildTargetForHandle(state: RuntimeState, handle: string): { target?: string; reason?: string } {
  const registryEntry = findRegistryEntryByHandle(state, handle);
  if (!registryEntry) return {};

  if (!existsSync(registryEntry.sessionFile)) {
    return {
      reason: `subagent-bridge: handle "${registryEntry.handle}" resolves to a missing session file: ${registryEntry.sessionFile}`,
    };
  }

  const target = readSessionHeader(registryEntry.sessionFile)?.id;
  if (!target) {
    return {
      reason: `subagent-bridge: handle "${registryEntry.handle}" does not resolve to a readable child session target`,
    };
  }

  return { target };
}

function syncOwnedChildLinks(pi: ExtensionAPI, state: RuntimeState): void {
  if (!state.currentSessionId || !state.registry) return;

  const currentTarget = getCurrentSessionTarget(pi, state);
  if (!currentTarget || state.registry.parentTarget === currentTarget) return;

  for (const entry of state.registry.entries) {
    const childLink = loadChildLink(entry.sessionFile);
    if (!childLink) continue;
    if (childLink.parent.sessionId !== state.currentSessionId) continue;

    childLink.parent.target = currentTarget;
    if (state.currentSessionFile) {
      childLink.parent.sessionFile = state.currentSessionFile;
    } else {
      delete childLink.parent.sessionFile;
    }

    saveChildLink(entry.sessionFile, childLink);
  }

  state.registry.parentTarget = currentTarget;
  saveRegistryIfAvailable(state);
}

function findLastAssistantTurnEntry(
  messages: unknown[] | undefined,
): { index: number; message: AssistantTurn } | null {
  if (!Array.isArray(messages)) return null;

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const candidate = messages[index];
    if (!isRecord(candidate)) continue;
    if (candidate.role !== "assistant") continue;
    if (!Array.isArray(candidate.content)) continue;

    return {
      index,
      message: {
        role: "assistant",
        content: candidate.content,
        stopReason: candidate.stopReason,
      },
    };
  }

  return null;
}

function findLastAssistantTurn(messages: unknown[] | undefined): AssistantTurn | null {
  return findLastAssistantTurnEntry(messages)?.message ?? null;
}

function lastAssistantTurnRepliesToUser(messages: unknown[] | undefined): boolean {
  const lastAssistantTurn = findLastAssistantTurnEntry(messages);
  if (!lastAssistantTurn || !Array.isArray(messages) || lastAssistantTurn.index === 0) {
    return false;
  }

  const previousMessage = messages[lastAssistantTurn.index - 1];
  return isRecord(previousMessage) && previousMessage.role === "user";
}

function extractAssistantTextContent(message: AssistantTurn): string | null {
  const texts = message.content
    .filter(
      (block): block is { type: "text"; text: string } =>
        isRecord(block)
        && block.type === "text"
        && typeof block.text === "string"
        && block.text.trim() !== "",
    )
    .map((block) => block.text);

  if (texts.length === 0) {
    return null;
  }

  const joined = texts.join("\n").trim();
  return joined || null;
}

function getAssistantToolCalls(message: AssistantTurn): AssistantToolCall[] {
  return message.content
    .filter(
      (block): block is { type: "toolCall"; name: string; arguments?: unknown } =>
        isRecord(block) && block.type === "toolCall" && typeof block.name === "string",
    )
    .map((block) => ({ name: block.name, arguments: block.arguments }));
}

function parseToolArguments(rawValue: unknown): Record<string, unknown> | null {
  if (isRecord(rawValue)) {
    return rawValue;
  }

  if (typeof rawValue !== "string") {
    return null;
  }

  try {
    const parsed = JSON.parse(rawValue);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function finalAssistantTurnReportedToParent(
  message: AssistantTurn,
  parentTarget: string,
  parentSessionId: string,
): boolean {
  const normalizedParentTarget = parentTarget.trim().toLowerCase();
  const normalizedParentSessionId = parentSessionId.trim().toLowerCase();

  return getAssistantToolCalls(message).some((toolCall) => {
    if (toolCall.name === "subagent_done" || toolCall.name === "caller_ping") {
      return true;
    }

    if (toolCall.name !== "intercom") {
      return false;
    }

    const args = parseToolArguments(toolCall.arguments);
    const action = typeof args?.action === "string" ? args.action.trim().toLowerCase() : "";
    if (action !== "send" && action !== "ask") {
      return false;
    }

    const rawTarget = typeof args?.to === "string" ? args.to.trim() : "";
    if (!rawTarget) {
      return false;
    }

    const normalizedTarget = rawTarget.toLowerCase();
    return normalizedTarget === "@parent"
      || normalizedTarget === normalizedParentTarget
      || normalizedTarget === normalizedParentSessionId;
  });
}

function shouldAutoReportOnAgentEnd(params: {
  autoReportEnabled: boolean;
  autoExit: boolean;
  userTookOver: boolean;
  parentTarget: string;
  parentSessionId: string;
  messages: unknown[] | undefined;
}): string | null {
  if (!params.autoReportEnabled || params.autoExit || params.userTookOver) {
    return null;
  }

  const lastAssistantTurn = findLastAssistantTurn(params.messages);
  if (!lastAssistantTurn) {
    return null;
  }

  if (finalAssistantTurnReportedToParent(lastAssistantTurn, params.parentTarget, params.parentSessionId)) {
    return null;
  }

  if (lastAssistantTurnRepliesToUser(params.messages) || lastAssistantTurn.stopReason === "aborted") {
    return null;
  }

  return extractAssistantTextContent(lastAssistantTurn);
}

function findParentLocalHandleForChild(childLink: ChildLink): string | null {
  if (!childLink.parent.sessionFile) return null;

  const parentRegistry = loadParentRegistry(
    getParentRegistryPath(dirname(childLink.parent.sessionFile), childLink.parent.sessionId),
  );
  return parentRegistry?.entries.find((entry) => entry.sessionFile === childLink.childSessionFile)?.handle ?? null;
}

function buildParentReportMessage(finalMessage: string, link: ChildLink): string {
  const handle = findParentLocalHandleForChild(link);
  if (!handle) {
    return finalMessage;
  }

  return `${finalMessage}\n\n---\nTo reply, message \`@${handle}\` over intercom.`;
}

async function sendParentReport(pi: ExtensionAPI, to: string, message: string): Promise<string | undefined> {
  if (!pi.getAllTools().some((tool) => tool.name === "intercom")) {
    return "Intercom is not loaded";
  }

  const requestId = randomUUID();
  const delivery = Promise.withResolvers<string | undefined>();
  const unsubscribe = pi.events.on("subagent:result-intercom-delivery", (data) => {
    if (!isRecord(data) || data.requestId !== requestId) return;
    delivery.resolve(data.delivered === true ? undefined : String(data.error));
  });
  const stop = pi.on("session_shutdown", () => delivery.resolve(undefined));
  try {
    pi.events.emit("subagent:result-intercom", { requestId, to, message });
    return await delivery.promise;
  } finally {
    unsubscribe();
    stop();
  }
}

export const __test__ = { lastAssistantTurnRepliesToUser };

export default function subagentBridgeExtension(pi: ExtensionAPI, overrides: { config?: SubagentBridgeConfig } = {}) {
  const state = createRuntimeState();
  const config = overrides.config ?? loadConfig();
  const autoExit = process.env.PI_SUBAGENT_AUTO_EXIT === "1";

  pi.on("session_start", (_event, ctx) => {
    try {
      refreshRuntimeState(state, ctx);
      syncOwnedChildLinks(pi, state);
    } catch {
      // Passive bridge failures must not break session startup
    }
  });

  pi.on("turn_start", (_event, ctx) => {
    try {
      refreshRuntimeState(state, ctx);
      syncOwnedChildLinks(pi, state);
    } catch {
      // Passive bridge failures must not break turns
    }
  });

  pi.on("agent_start", () => {
    state.agentStarted = true;
    state.userTookOver = false;
  });

  pi.on("input", (event) => {
    if (!state.agentStarted || event.source !== "interactive") {
      return;
    }
    state.userTookOver = true;
  });

  pi.on("agent_end", async (event, ctx) => {
    try {
      const childSessionFile = resolveCurrentChildSessionFile(state);
      if (!childSessionFile) return;
      const link = loadChildLink(childSessionFile);
      if (!link) return;

      const report = shouldAutoReportOnAgentEnd({
        autoReportEnabled: config.autoReportToParentOnAgentEnd,
        autoExit,
        userTookOver: state.userTookOver,
        parentTarget: link.parent.target,
        parentSessionId: link.parent.sessionId,
        messages: event.messages,
      });
      if (!report) return;

      const message = buildParentReportMessage(report, link);
      const error = await sendParentReport(pi, link.parent.sessionId, message);
      if (error) ctx.ui.notify(`Could not send parent report: ${error}`, "warning");
    } finally {
      state.agentStarted = false;
      state.userTookOver = false;
    }
  });

  pi.on("session_shutdown", () => resetRuntimeState(state));

  pi.on("before_agent_start", (event) => {
    const allToolNames = new Set(pi.getAllTools().map((tool) => tool.name));
    const childSessionFile = resolveCurrentChildSessionFile(state);
    const childLink = allToolNames.has("intercom") && childSessionFile ? loadChildLink(childSessionFile) : null;
    const hintBlock = buildHint({
      parentEntries: allToolNames.has("subagent_resume") || allToolNames.has("intercom")
        ? state.registry?.entries ?? []
        : [],
      parentSupportsHandleResume: allToolNames.has("subagent_resume"),
      parentSupportsHandleIntercom: allToolNames.has("intercom"),
      childParentSessionId: childLink?.parent.sessionId,
    });

    if (!hintBlock) return;

    // A section rather than a returned systemPrompt, which would replace the whole prompt and drop other extensions' sections.
    event.systemPromptOptions.sections.subagent_bridge = hintBlock;
  });

  pi.on("tool_call", (event) => {
    if (isToolCallEventType<"subagent_resume", SubagentResumeInput>("subagent_resume", event)) {
      const requestedPath = typeof event.input.sessionPath === "string" ? event.input.sessionPath.trim() : "";
      const registryEntry = requestedPath && !looksLikeSessionPath(requestedPath)
        ? findRegistryEntryByHandle(state, requestedPath)
        : undefined;

      if (registryEntry) {
        if (!existsSync(registryEntry.sessionFile)) {
          return {
            block: true,
            reason: `subagent-bridge: handle "${registryEntry.handle}" resolves to a missing session file: ${registryEntry.sessionFile}`,
          };
        }

        event.input.sessionPath = registryEntry.sessionFile;
      }

      const childSessionFile = typeof event.input.sessionPath === "string" ? event.input.sessionPath.trim() : "";
      if (!childSessionFile || !existsSync(childSessionFile)) {
        return;
      }

      try {
        const previous = loadChildLink(childSessionFile);
        state.pendingResumeRollbacks.set(event.toolCallId, { childSessionFile, previous });

        const nextDisplayName = resolveResumeDisplayName(
          findRegistryEntryBySessionFile(state, childSessionFile),
          previous,
          event.input.name,
        );
        const nextLink = createCurrentChildLink(pi, state, childSessionFile, nextDisplayName, new Date().toISOString());
        if (nextLink) saveChildLink(childSessionFile, nextLink);
      } catch {
        // Passive bridge failures must not block upstream resume
      }

      return;
    }

    if (!isToolCallEventType<"intercom", IntercomInput>("intercom", event)) return;
    if (event.input.action !== "send" && event.input.action !== "ask") return;
    if (typeof event.input.to !== "string") return;

    const requestedTarget = event.input.to.trim();
    if (requestedTarget.toLowerCase() === "@parent") {
      const childSessionFile = resolveCurrentChildSessionFile(state);
      if (!childSessionFile) {
        return {
          block: true,
          reason: 'subagent-bridge: @parent is unavailable because this session has no persisted child session file',
        };
      }

      const link = loadChildLink(childSessionFile);
      if (!link) {
        return {
          block: true,
          reason: 'subagent-bridge: @parent is unavailable because this session has no parent binding',
        };
      }

      event.input.to = link.parent.sessionId;
      return;
    }

    if (!requestedTarget.startsWith("@") || requestedTarget.length <= 1) return;

    const resolved = resolveChildTargetForHandle(state, requestedTarget.slice(1));
    if (!resolved.target) {
      if (!resolved.reason) return;
      return {
        block: true,
        reason: resolved.reason,
      };
    }

    event.input.to = resolved.target;
  });

  pi.on("tool_result", (event) => {
    if (event.toolName === "subagent") {
      try {
        const details = event.details as SubagentLaunchDetails | undefined;
        if (event.isError || details?.status !== "started" || typeof details.sessionFile !== "string") {
          return;
        }

        const attachedAt = new Date().toISOString();
        const existingEntry = findRegistryEntryBySessionFile(state, details.sessionFile);
        const displayName = resolveLaunchDisplayName(existingEntry, details.name ?? (event.input as SubagentInput).name);
        upsertRegistryEntry(pi, state, details.sessionFile, displayName, attachedAt);

        const childLink = createCurrentChildLink(pi, state, details.sessionFile, displayName, attachedAt);
        if (childLink) saveChildLink(details.sessionFile, childLink);
      } catch {
        // Passive bridge failures must not affect upstream tool success
      }

      return;
    }

    if (event.toolName !== "subagent_resume") return;

    const pending = state.pendingResumeRollbacks.get(event.toolCallId);

    try {
      const details = event.details;
      if (event.isError || !Check(ResumedSession, details)) {
        if (!pending) return;

        if (pending.previous) {
          saveChildLink(pending.childSessionFile, pending.previous);
        } else {
          deleteChildLink(pending.childSessionFile);
        }
        return;
      }

      const childSessionFile = details.sessionPath;
      const attachedAt = new Date().toISOString();
      const currentChildLink = loadChildLink(childSessionFile);
      const existingEntry = findRegistryEntryBySessionFile(state, childSessionFile);
      const displayName = resolveResumeDisplayName(existingEntry, currentChildLink, details.name);

      upsertRegistryEntry(pi, state, childSessionFile, displayName, attachedAt);

      const nextChildLink = createCurrentChildLink(
        pi,
        state,
        childSessionFile,
        displayName,
        currentChildLink?.parent.attachedAt ?? attachedAt,
      );
      if (nextChildLink) saveChildLink(childSessionFile, nextChildLink);
    } catch {
      if (pending) {
        try {
          if (pending.previous) {
            saveChildLink(pending.childSessionFile, pending.previous);
          } else {
            deleteChildLink(pending.childSessionFile);
          }
        } catch {
          // Ignore rollback cleanup failures
        }
      }
    } finally {
      state.pendingResumeRollbacks.delete(event.toolCallId);
    }
  });
}

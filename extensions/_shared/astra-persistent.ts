import { AgentSession, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Value } from "typebox/value";

const CHANNEL = "pi-codex-persistent:v1";
const SCOPE = "astra-persistent-scope";
const Selection = Type.Object({ protocol: Type.Literal(1), sessionId: Type.String(), enabled: Type.Boolean() });

type PersistentAPI = Pick<ExtensionAPI, "on" | "events" | "getCommands" | "appendEntry"> & {
  sendUserMessage(content: string, options: { expandPromptTemplates: boolean }): void;
};

export function isAstra(model: { provider: string; id: string } | undefined): boolean {
  return model?.provider === "openai-codex" && model.id === "gpt-6.3-astra";
}

function hasCommand(pi: PersistentAPI): boolean {
  return pi.getCommands().some(c => c.source === "extension" && c.name === "persistent");
}

export function supportsPersistent(pi: PersistentAPI, ctx: ExtensionContext): boolean {
  if (!isAstra(ctx.model)) return false;
  const probe = { protocol: 1, action: "native", ctx, native: false };
  pi.events.emit(CHANNEL, probe);
  return probe.native && hasCommand(pi);
}

// Codex Conversion's /persistent command can span models. Only the "astra" scope ends on switch.
export type PersistentMode = "astra" | "session" | "off";

export function persistentMode(pi: PersistentAPI, ctx: ExtensionContext): PersistentMode {
  const branch = ctx.sessionManager.getBranch();
  let scope: "astra" | "session" | undefined;
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i];
    if (entry.type !== "custom") continue;
    if (entry.customType === SCOPE && (entry.data === "astra" || entry.data === "session")) scope ??= entry.data;
    if (entry.customType !== "codex-persistent") continue;
    const data: unknown = entry.data;
    if (!Value.Check(Selection, data) || data.sessionId !== ctx.sessionManager.getSessionId()) return "off";
    if (!data.enabled || !hasCommand(pi)) return "off";
    return scope ?? "session";
  }
  return "off";
}

export function setPersistent(pi: PersistentAPI, ctx: ExtensionContext, mode: PersistentMode): void {
  if (mode === "astra" && !supportsPersistent(pi, ctx)) {
    throw new Error("Persistent requires openai-codex/gpt-6.3-astra and Pi Codex Provider.");
  }
  const current = persistentMode(pi, ctx);
  if (current === mode) return;
  if (!ctx.isIdle()) throw new Error("Stop the current turn before changing Persistent mode.");
  if (mode === "astra") guardSwitch(pi, ctx);
  if (current === "off" || mode === "off") {
    if (!hasCommand(pi)) throw new Error("The /persistent command is unavailable.");
    const enabled = mode !== "off";
    pi.sendUserMessage(enabled ? "/persistent on" : "/persistent off", { expandPromptTemplates: true });
    if ((persistentMode(pi, ctx) !== "off") !== enabled) throw new Error("Codex did not change Persistent mode.");
  }
  if (mode !== "off") pi.appendEntry(SCOPE, mode);
}

const METHOD = "_getThinkingLevelForModelSwitch";
const PATCH = Symbol.for("pi.model-accessor.patch.v1");
const SwitchFunction = Type.Function([Type.Unknown()], Type.String());
type Switch = ((this: AgentSession, model: NonNullable<ExtensionContext["model"]>, ...args: unknown[]) => string)
  & { [PATCH]?: { active: boolean; original: Switch; astraSession?: ExtensionContext["sessionManager"] } };

function currentSwitch(): Switch {
  const method: unknown = Object.getOwnPropertyDescriptor(AgentSession.prototype, METHOD)?.value;
  if (!Value.Check(SwitchFunction, method)) throw new Error(`Pi is missing AgentSession.${METHOD}.`);
  return method;
}

export function restoreAstraGuard(pi: PersistentAPI): void {
  const restore = (_event: { type: "resources_discover" | "session_tree" }, ctx: ExtensionContext) => {
    if (persistentMode(pi, ctx) === "astra") guardSwitch(pi, ctx);
  };
  pi.on("resources_discover", restore);
  pi.on("session_tree", restore);
}

function guardSwitch(pi: PersistentAPI, ctx: ExtensionContext): void {
  const original = currentSwitch();
  const manager = ctx.sessionManager;
  // Several extensions can install this guard. Each session needs only one copy.
  for (let fn = original; fn[PATCH]; fn = fn[PATCH].original) {
    if (fn[PATCH].astraSession === manager) return;
  }
  const state = { active: true, original, astraSession: manager };
  // Pi emits model_select too late to block a switch. Codex requires an idle session for /persistent off.
  const guarded: Switch = function (target, ...args) {
    if (state.active && this.sessionManager === manager && !ctx.isIdle() && !isAstra(target) &&
        isAstra(this.model) && persistentMode(pi, ctx) === "astra") {
      throw new Error("Stop the current turn before switching models out of Persistent mode.");
    }
    return original.call(this, target, ...args);
  };
  guarded[PATCH] = state;
  Reflect.set(AgentSession.prototype, METHOD, guarded);
  pi.on("model_select", (event, current) => {
    if (isAstra(event.previousModel) && !isAstra(event.model) && persistentMode(pi, current) === "astra") {
      setPersistent(pi, current, "off");
    }
  });
  pi.on("session_shutdown", () => {
    state.active = false;
    let current = currentSwitch();
    while (current[PATCH] && !current[PATCH].active) current = current[PATCH].original;
    Reflect.set(AgentSession.prototype, METHOD, current);
  });
}

import { join } from "node:path";
import type { ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import {
    getAgentDir, type ExtensionAPI, type ExtensionContext, type ExtensionEvent, type ExtensionFactory, type ExtensionHandler,
    type SessionBeforeTreeEvent, type SessionBeforeTreeResult, type SessionEntry, type SessionStartEvent,
} from "@earendil-works/pi-coding-agent";
import { collectNestedFileActions, registerFilesTouchedTracking } from "../_shared/files-touched-core.ts";

type Registration =
    | ["session_start", ExtensionHandler<SessionStartEvent>]
    | ["session_before_tree", ExtensionHandler<SessionBeforeTreeEvent, SessionBeforeTreeResult>]
    | [Exclude<ExtensionEvent["type"], "session_start" | "session_before_tree">, unknown];
type Subscribe = (...args: Registration) => () => void;

function cellActions(message: ToolResultMessage, cwd: string): ToolCall[] {
    const calls: ToolCall[] = [];
    for (const { action } of collectNestedFileActions([message], cwd)) {
        const paths = action.kind === "move" ? [action.from, action.to] : [action.path];
        const name = action.kind === "touch" && action.operation === "read" ? "read" : "edit";
        for (const path of paths) {
            calls.push({ type: "toolCall", id: message.toolCallId + ":file:" + calls.length, name, arguments: { path } });
        }
    }
    for (const call of message.nestedCalls?.calls ?? []) {
        if (call.name === "bash" || call.name === "exec_command") {
            calls.push({ type: "toolCall", id: call.id, name: "bash", arguments: {} });
        }
    }
    return calls;
}

// Prompt Template Model counts assistant tool calls. Expand only its view, never Pi's stored or model-facing messages.
function templateEntries(entries: SessionEntry[], cwd: string): SessionEntry[] {
    const byCell = new Map<string, ToolCall[]>();
    for (const entry of entries) {
        if (entry.type !== "message" || entry.message.role !== "toolResult") continue;
        const message = entry.message;
        if (message.toolName !== "exec" && message.toolName !== "wait") continue;
        const calls = cellActions(message, cwd);
        if (calls.length) byCell.set(message.toolCallId, calls);
    }
    if (!byCell.size) return entries;
    return entries.map((entry) => {
        if (entry.type !== "message" || entry.message.role !== "assistant") return entry;
        const extra = entry.message.content.flatMap((block) => block.type === "toolCall" ? byCell.get(block.id) ?? [] : []);
        if (!extra.length) return entry;
        return { ...entry, message: { ...entry.message, content: [...entry.message.content, ...extra] } };
    });
}

function templateContext<T extends ExtensionContext>(ctx: T): T {
    const manager = new Proxy(ctx.sessionManager, {
        get(target, key: keyof ExtensionContext["sessionManager"]) {
            if (key === "getBranch") return (id?: string) => templateEntries(target.getBranch(id), ctx.cwd);
            return target[key];
        },
    });
    return new Proxy(ctx, {
        get(target, key: keyof ExtensionContext) {
            return key === "sessionManager" ? manager : target[key];
        },
    });
}

export default async function promptTemplateActions(pi: ExtensionAPI) {
    const { default: load }: { default: ExtensionFactory } =
        await import(join(getAgentDir(), "extensions/pi-prompt-template-model/index.ts"));
    registerFilesTouchedTracking(pi);
    const on = new Proxy<ExtensionAPI["on"]>(pi.on, {
        apply(register: Subscribe, _receiver, args: Registration) {
            const [event, handler] = args;
            // Programmatic prompt invocations use the context saved at session start.
            if (event === "session_start") return pi.on(event, (start, ctx) => handler(start, templateContext(ctx)));
            if (event === "session_before_tree") {
                return pi.on(event, (tree, ctx) => {
                    const { preparation } = tree;
                    const entriesToSummarize = templateEntries(preparation.entriesToSummarize, ctx.cwd);
                    return handler({ ...tree, preparation: { ...preparation, entriesToSummarize } }, ctx);
                });
            }
            return register(...args);
        },
    });
    await load({
        ...pi, on,
        registerCommand(name, command) {
            pi.registerCommand(name, {
                ...command,
                handler: (args, ctx) => command.handler(args, templateContext(ctx)),
            });
        },
    });
}

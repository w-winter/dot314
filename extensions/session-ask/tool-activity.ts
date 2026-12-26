import type { ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import type { ExtensionContext, SessionMessageEntry } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";

import { selectedPath } from "./session-transcript.mts";

const nestedCall = Type.Object({
    name: Type.String(),
    status: Type.Enum(["ok", "error", "unfinished"] as const, { type: "string" }),
});

export const activitySchema = Type.Union([
    Type.Object({ name: Type.String(), status: Type.Literal("no result") }),
    Type.Object({
        name: Type.String(), status: Type.Enum(["ok", "error"] as const, { type: "string" }), resultEntryId: Type.String(),
        nestedCalls: Type.Optional(Type.Object({ calls: Type.Array(nestedCall), complete: Type.Boolean() })),
    }),
]);
export type Activity = Static<typeof activitySchema>;

function summarizeNested({ calls, complete }: NonNullable<ToolResultMessage["nestedCalls"]>) {
    const distinct = new Map<string, Static<typeof nestedCall>>();
    for (const { name, status } of calls) distinct.set(status + ":" + name, { name, status });
    return { calls: [...distinct.values()], complete };
}

/** Walk one effective path backwards so each call sees its next visible result, even outside the page. */
export function branchActivity(
    manager: ExtensionContext["sessionManager"], leafId: string, compactedOnly: boolean, signal?: AbortSignal,
) {
    const { branch, edits, cut } = selectedPath(manager, leafId, signal);
    const activity = new Map<string, Activity[]>();
    const results = new Map<string, Activity>();
    function takeResult({ id, name }: ToolCall): Activity {
        const result = results.get(id);
        results.delete(id);
        return result ?? { name, status: "no result" };
    }

    function recordMessage({ id, message }: SessionMessageEntry) {
        const edit = edits.get(id);
        if (edit?.replacement === null) return;
        if (message.role === "toolResult") {
            results.set(message.toolCallId, {
                name: message.toolName, status: message.isError ? "error" : "ok", resultEntryId: id,
                ...(message.nestedCalls && { nestedCalls: summarizeNested(message.nestedCalls) }),
            });
            return;
        }
        if (message.role !== "assistant") return;
        const content = edit ? edit.replacement.content : message.content;
        if (!Array.isArray(content)) return;
        const calls = content.filter(block => block.type === "toolCall").map(takeResult);
        if (calls.length) activity.set(id, calls);
    }

    const end = compactedOnly ? cut : branch.length;
    for (let i = end - 1; i >= 0; i--) {
        signal?.throwIfAborted();
        const entry = branch[i];
        if (entry.type === "message") recordMessage(entry);
    }
    return activity;
}

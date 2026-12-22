import type { SDKAssistantMessage, SDKModelRefusalFallbackMessage, SDKModelRefusalNoFallbackMessage, SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AssistantMessage, AssistantMessageDiagnostic } from "@earendil-works/pi-ai";
import { discardReplyBlocks } from "./assistant-stream.ts";
import type { QueryContext } from "./query-state.ts";

export type RefusalNotice = SDKModelRefusalFallbackMessage | SDKModelRefusalNoFallbackMessage;

/** One SDK query can span several Pi turns. A retraction belongs only to the still-open turn. */
export class ReplyRetractions {
	private output: AssistantMessage | null = null;
	private readonly slots = new Map<string, number[]>();
	private readonly withdrawn = new Set<string>();

	retract(c: QueryContext, uuids: readonly string[] | undefined): void {
		if (!Boolean(uuids) || !Boolean(c.currentPiStream) || c.turnOutput !== this.output) return;
		const removed = new Set<number>();
		for (const uuid of uuids) {
			const slots = this.slots.get(uuid);
			if (!Boolean(slots)) continue;
			this.slots.delete(uuid);
			this.withdrawn.add(uuid);
			for (const slot of slots) removed.add(slot);
		}
		if (removed.size === 0) return;
		discardReplyBlocks(c, removed);
		// A replacement may arrive as a completed message with no stream of its own.
		const attempt = c.streamAttempt;
		if (Boolean(attempt) && attempt.slots.some(slot => removed.has(slot))) {
			c.streamAttempt = null;
			c.turnSawStreamEvent = false;
		}
	}

	accept(c: QueryContext, message: SDKAssistantMessage): boolean {
		if (this.output !== c.turnOutput) {
			this.output = c.turnOutput;
			this.slots.clear();
			this.withdrawn.clear();
		}
		if (this.withdrawn.has(message.uuid)) return false;
		this.retract(c, message.supersedes);
		return true;
	}

	/** Streamed envelopes identify one just-completed block. A non-streamed envelope can add several. */
	record(c: QueryContext, message: SDKAssistantMessage, before: number): void {
		if (!Boolean(message.uuid) || this.slots.has(message.uuid) || !Boolean(c.currentPiStream)) return;
		const slots: number[] = [];
		for (let i = before; i < c.turnBlocks.length; i++) slots.push(i);
		const attempt = c.streamAttempt;
		if (slots.length === 0 && Boolean(attempt) && attempt.id === message.message.id) {
			const last = attempt.slots.at(-1);
			if (last !== undefined && matchesBlock(c.turnOutput.content[last], message.message.content[0])) slots.push(last);
		}
		if (slots.length > 0) this.slots.set(message.uuid, slots);
	}
}

function matchesBlock(block: AssistantMessage["content"][number], sdk: SDKAssistantMessage["message"]["content"][number]): boolean {
	if (!Boolean(sdk)) return false;
	if (block.type === "text") return sdk.type === "text" && block.text === sdk.text;
	if (block.type === "thinking") return sdk.type === "thinking" && block.thinking === sdk.thinking;
	return sdk.type === "tool_use" && block.id === sdk.id;
}

/** The result identifies a refusal even when Claude Code omits the separate notice. */
export function refusalDiagnostic(modelId: string, notice: RefusalNotice | undefined): AssistantMessageDiagnostic {
	const details: NonNullable<AssistantMessageDiagnostic["details"]> = { originalModel: modelId };
	if (notice !== undefined) {
		details.originalModel = notice.original_model;
		if (notice.api_refusal_category !== undefined) details.category = notice.api_refusal_category;
		// compat-ok: The SDK names a replacement only when Claude Code switched models.
		if (notice.subtype === "model_refusal_fallback") details.fallbackModel = notice.fallback_model;
	}
	return { type: "claude_refusal", timestamp: Date.now(), details };
}

export function refusalError(result: SDKResultMessage): string {
	const detail = result.subtype === "success" ? result.result : result.errors.join("\n");
	const message = "Claude declined this request. Use /model to choose another model.";
	return detail ? `${message}\n${detail}` : message;
}

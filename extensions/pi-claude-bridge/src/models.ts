// Canonical selection + display order for the model picker.
// Extracted from index.ts so tests can import without activating the extension.

import type { Model } from "@earendil-works/pi-ai";

export const FABLE_5_2_MODEL_ID = "claude-fable-5-2";
export const FABLE_5_1_MODEL_ID = "claude-fable-5-1";
// Claude Code uses this model when the primary is overloaded or unavailable.
export const FABLE_FALLBACK_MODEL_ID = "claude-opus-4-8";
const OPUS_5_6_MODEL_ID = "claude-opus-5-6";
export const OPUS_5_5_MODEL_ID = "claude-opus-5-5";
export const OPUS_5_MODEL_ID = "claude-opus-5";
const SONNET_5_6_MODEL_ID = "claude-sonnet-5-6";
export const SONNET_5_5_MODEL_ID = "claude-sonnet-5-5";
export const SONNET_5_MODEL_ID = "claude-sonnet-5";
export const HAIKU_5_5_MODEL_ID = "claude-haiku-5-5";

export function isFableModel(modelId: string): boolean {
	return modelId === FABLE_5_2_MODEL_ID || modelId === FABLE_5_1_MODEL_ID;
}

export function fallbackModelForPrimaryModel(modelId: string): string | undefined {
	return isFableModel(modelId) || modelId === OPUS_5_5_MODEL_ID || modelId === OPUS_5_MODEL_ID
		? FABLE_FALLBACK_MODEL_ID
		: undefined;
}

export const MODEL_IDS_IN_ORDER = [
	FABLE_5_2_MODEL_ID,
	FABLE_5_1_MODEL_ID,
	OPUS_5_6_MODEL_ID,
	OPUS_5_5_MODEL_ID,
	OPUS_5_MODEL_ID,
	FABLE_FALLBACK_MODEL_ID,
	"claude-opus-4-7",
	"claude-opus-4-6",
	SONNET_5_6_MODEL_ID,
	SONNET_5_5_MODEL_ID,
	SONNET_5_MODEL_ID,
	"claude-sonnet-4-6",
	HAIKU_5_5_MODEL_ID,
	"claude-haiku-4-5",
];

type BridgeModelMetadata = Pick<
	Model<"claude-bridge">,
	"id" | "name" | "reasoning" | "thinkingLevelMap" | "input" | "cost" | "contextWindow" | "maxTokens"
>;

// USD per million tokens: https://platform.claude.com/docs/en/about-claude/pricing
// `off: null` marks a model that rejects disabled thinking: Claude Code sends no
// thinking mode for it, so the API's default thinking applies, and Pi hides off.
const FALLBACK_MODELS: Record<string, BridgeModelMetadata> = {
	[FABLE_5_2_MODEL_ID]: {
		id: FABLE_5_2_MODEL_ID,
		name: "Claude Fable 5.2",
		cost: { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
		reasoning: true,
		thinkingLevelMap: { off: null, xhigh: "xhigh", max: "max" },
		input: ["text", "image"],
		contextWindow: 1000000,
		maxTokens: 128000,
	},
	[FABLE_5_1_MODEL_ID]: {
		id: FABLE_5_1_MODEL_ID,
		name: "Claude Fable 5.1",
		cost: { input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.5 },
		reasoning: true,
		thinkingLevelMap: { off: null, xhigh: "xhigh", max: "max" },
		input: ["text", "image"],
		contextWindow: 1000000,
		maxTokens: 128000,
	},
	[OPUS_5_6_MODEL_ID]: {
		id: OPUS_5_6_MODEL_ID,
		name: "Claude Opus 5.6",
		cost: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
		reasoning: true,
		thinkingLevelMap: { off: null, minimal: null, xhigh: "xhigh", max: "max" },
		input: ["text", "image"],
		contextWindow: 1000000,
		maxTokens: 128000,
	},
	[OPUS_5_5_MODEL_ID]: {
		id: OPUS_5_5_MODEL_ID,
		name: "Claude Opus 5.5",
		cost: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
		reasoning: true,
		thinkingLevelMap: { off: null, xhigh: "xhigh", max: "max" },
		input: ["text", "image"],
		contextWindow: 1000000,
		maxTokens: 128000,
	},
	[OPUS_5_MODEL_ID]: {
		id: OPUS_5_MODEL_ID,
		name: "Claude Opus 5",
		cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
		reasoning: true,
		thinkingLevelMap: { xhigh: "xhigh", max: "max" },
		input: ["text", "image"],
		contextWindow: 1000000,
		maxTokens: 128000,
	},
	[FABLE_FALLBACK_MODEL_ID]: {
		id: FABLE_FALLBACK_MODEL_ID,
		name: "Claude Opus 4.8",
		cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
		reasoning: true,
		thinkingLevelMap: { xhigh: "xhigh" },
		input: ["text", "image"],
		contextWindow: 1000000,
		maxTokens: 128000,
	},
	[SONNET_5_6_MODEL_ID]: {
		id: SONNET_5_6_MODEL_ID,
		name: "Claude Sonnet 5.6",
		cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
		reasoning: true,
		thinkingLevelMap: { off: null, minimal: null, xhigh: "xhigh", max: "max" },
		input: ["text", "image"],
		contextWindow: 1000000,
		maxTokens: 128000,
	},
	[SONNET_5_5_MODEL_ID]: {
		id: SONNET_5_5_MODEL_ID,
		name: "Claude Sonnet 5.5",
		cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
		reasoning: true,
		thinkingLevelMap: { off: null, xhigh: "xhigh", max: "max" },
		input: ["text", "image"],
		contextWindow: 1000000,
		maxTokens: 128000,
	},
	[SONNET_5_MODEL_ID]: {
		id: SONNET_5_MODEL_ID,
		name: "Claude Sonnet 5",
		cost: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
		reasoning: true,
		thinkingLevelMap: { xhigh: "xhigh", max: "max" },
		input: ["text", "image"],
		contextWindow: 1000000,
		maxTokens: 128000,
	},
	[HAIKU_5_5_MODEL_ID]: {
		id: HAIKU_5_5_MODEL_ID,
		name: "Claude Haiku 5.5",
		cost: {
			input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125,
			tiers: [{ inputTokensAbove: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 }],
		},
		reasoning: true,
		thinkingLevelMap: { off: null, minimal: null, xhigh: "xhigh", max: "max" },
		input: ["text", "image"],
		contextWindow: 1000000,
		maxTokens: 128000,
	},
};

// Human label for the safety-fallback notice. Every id Claude Code 2.1.284
// reroutes from or to has an entry above; the raw id is the last-resort label.
export function modelDisplayName(modelId: string): string {
	return FALLBACK_MODELS[modelId]?.name ?? modelId;
}

// Project pi-ai's model entries down to the fields pi's registerProvider expects,
// keep MODEL_IDS_IN_ORDER ordering, and fill bridge-owned metadata for supported
// IDs absent from pi-ai. Unknown missing IDs are still dropped.
export function buildModels(piAiModels: readonly BridgeModelMetadata[]) {
	return MODEL_IDS_IN_ORDER
		.map((id) => piAiModels.find((m) => m.id === id) ?? FALLBACK_MODELS[id])
		.filter((m) => m != null)
		// Forward thinkingLevelMap so per-model overrides (e.g. opus-4-7 mapping
		// xhigh→xhigh instead of xhigh→max) are visible to the effort lookup.
		.map(({ id, name, reasoning, input, cost, contextWindow, maxTokens, thinkingLevelMap }) => ({
			id, name, reasoning, input, cost, contextWindow, maxTokens, thinkingLevelMap,
		}));
}

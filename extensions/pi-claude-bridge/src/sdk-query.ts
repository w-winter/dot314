// Shared mutable SDK query factory + its test seam. In its own module so both
// the provider entry (index.ts) and the account host spawn children through
// the same seam — tests swap the factory once and every spawn path honors it.

import { query, type Settings } from "@anthropic-ai/claude-agent-sdk";

/** Pi supplies the prompt. Flag settings take precedence over a loaded settings file's env. */
export function bridgeSettings(): Settings {
	return {
		autoDreamEnabled: false,
		autoMemoryEnabled: false,
		env: {
			CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
			CLAUDE_CODE_DISABLE_FILE_MENTIONS: "1",
			// Claude Code can retry the same model before switching to another one.
			CLAUDE_CODE_DISABLE_REFUSAL_RETRY: "1",
			CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: "1",
			CLAUDE_CODE_SILENT_TURN_REMINDER: "0",
		},
	};
}

export type SdkQueryFactory = typeof query;

let sdkQueryFactory: SdkQueryFactory = query;

/** Starts a query through the current factory, so a swapped test factory
 *  reaches every spawn path. */
export function sdkQuery(params: Parameters<SdkQueryFactory>[0]): ReturnType<SdkQueryFactory> {
	return sdkQueryFactory(params);
}

/** Test seam for exercising the real bridge retry/session orchestration without
 *  spending Claude usage. Production never calls this. */
export function __testSetSdkQueryFactory(factory?: SdkQueryFactory): void {
	sdkQueryFactory = factory ?? query;
}

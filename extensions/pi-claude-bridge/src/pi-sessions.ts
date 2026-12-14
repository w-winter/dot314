import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

// Which requests come from Pi's main agent. The systemPrompt replacement
// applies to that agent's prompt only; every other system prompt (Pi's own
// compaction and branch summaries, an extension's one-shot call, side chat,
// the subagent watchdog) reaches Claude unchanged, whatever its text says.

/** Where a request's system prompt came from, as the provider sees it. */
export interface SystemPromptOrigin {
	/** The request's replayed `preamble` section ("" if absent) when its system
	 * message carries sections, undefined when it carries none. Only Pi's
	 * session builds its prompt from sections; one-shot calls send plain
	 * content. The preamble tells Pi's default base from a session's own
	 * (config.ts::resolveSystemPrompt). */
	preamble?: string;
	/** The request's `options.sessionId`. */
	sessionId?: string;
	/** The request's `options.cacheRetention`. */
	cacheRetention?: string;
}

interface LiveSession {
	cwd: string;
	manager: ExtensionContext["sessionManager"];
}

// The provider and the session lifecycle handlers may run in different
// copies of the bridge, for example when a subagent loads its own copy.
const LIVE_SESSIONS_SYMBOL = Symbol.for("kendex.pi.claude-bridge.live-pi-sessions.v3");

function liveSessions(): Map<string, LiveSession> {
	// SAFETY: Only this module writes the versioned symbol, always with a map of live Pi sessions.
	const host = globalThis as typeof globalThis & { [LIVE_SESSIONS_SYMBOL]?: Map<string, LiveSession> };
	if (host[LIVE_SESSIONS_SYMBOL] === undefined) host[LIVE_SESSIONS_SYMBOL] = new Map<string, LiveSession>();
	return host[LIVE_SESSIONS_SYMBOL];
}

export function notePiSessionStarted(sessionId: string, session: LiveSession): void {
	liveSessions().set(sessionId, session);
}

export function notePiSessionEnded(sessionId: string): void {
	liveSessions().delete(sessionId);
}

export function livePiSession(sessionId: string | undefined): LiveSession | undefined {
	return sessionId === undefined ? undefined : liveSessions().get(sessionId);
}

/** The working directory of the Pi session a request belongs to. Pi passes
 *  providers no directory, and one process can run sessions in several:
 *  pi-subagents runs a foreground child in the parent's process, in the child's
 *  worktree. Claude Code tells the model the directory it starts in, so a query
 *  started in the process's directory would name the parent's checkout. A
 *  request from a session this process did not start uses the process's. */
export function piSessionCwd(sessionId: string | undefined): string {
	const session = livePiSession(sessionId);
	return session === undefined ? process.cwd() : session.cwd;
}

/**
 * How a request is known to come from Pi's main agent, or undefined when it
 * does not.
 *
 * - `sections`: Pi's session sends its prompt as a sections-only system
 *   message (AgentSession._preparePromptAndToolLoadout).
 * - `session`: a `before_agent_start` handler's prompt replaces those sections
 *   with plain content (_installAgentForcedPromptProjection), so provenance
 *   comes from the request. The main agent sends the live session's id
 *   (sdk.ts: `sessionId: sessionManager.getSessionId()`) and no
 *   cacheRetention. Pi's summaries go through completeSummarization, which
 *   always sets cacheRetention "none" and a fresh id unless the caller passes
 *   one (the bug-report summary passes the session's id); extension one-shots
 *   send no id or their own.
 */
export function piMainPromptEvidence(origin: SystemPromptOrigin | undefined): "sections" | "session" | undefined {
	if (!origin) return undefined;
	if (origin.preamble !== undefined) return "sections";
	if (origin.sessionId !== undefined && origin.cacheRetention !== "none" && liveSessions().has(origin.sessionId)) return "session";
	return undefined;
}

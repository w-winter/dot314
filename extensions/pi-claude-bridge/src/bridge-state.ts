import { type ExtensionAPI, type ExtensionContext, type ExtensionUIContext, type SessionEntry } from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import { debug, diagDump, diagGuidance } from "./debug.ts";
import { noteAnomaly } from "./agent-notice.ts";
import { UNVERIFIED_HISTORY_DIGEST } from "./history-digest.ts";
import { livePiSession, notePiSessionEnded, notePiSessionStarted } from "./pi-sessions.ts";
import { type QueryContext } from "./query-state.ts";
import { currentRequestLaneId } from "./request-lane.ts";
import { type RateLimitNoticeState } from "./rate-limit.ts";
import { mapToolName } from "./tool-mapping.ts";
import { summarizeMissingToolNames, type MissingToolResult } from "./tool-pairing-audit.ts";

/** Why a record was marked needsRebuild, for the debug log's syncResult and
 *  timing lines. */
export const REBUILD_MARKS = [
	"abort", "idle-timeout", "usage-credits", "history-replaced", "history-rewritten", "user-unresolved",
	"dropped-steers", "steering-write", "steering-failed", "tool-results-outstanding", "orphan-unverified", "host-resumed", "inherited", "failed-reply-retry",
	"transcript-written", "transcript-unverified",
] as const;
export type RebuildMark = typeof REBUILD_MARKS[number];

export interface SessionState {
	sessionId: string;
	cursor: number;
	cwd: string;
	/** Native record UUID of the latest observed assistant reply for this session. */
	transcriptLeaf?: string;
	// Claude Code session files and resume IDs are credential-profile scoped.
	// Missing values mean the legacy/default Claude profile (process env rules).
	// `claudeConfigDir` is the RESOLVED dir (see claudeDirForProfile) and is
	// in-memory only — persistence strips it and keeps just the opaque profile
	// id, re-deriving the dir through the router on restore.
	accountProfileId?: string;
	claudeConfigDir?: string;
	// Identity anchor of the pi conversation this record belongs to, encoded
	// component-wise as `u:<12hex>` or `u:<12hex>|a:<12hex>` (see
	// conversationFingerprint in session-persistence.ts): a short sha256 of the
	// FIRST user message's normalized text, plus — once the conversation has
	// one — of the FIRST assistant message's normalized text. Pi histories
	// never rewrite those opening messages — compact/tree-nav mutations set
	// needsRebuild instead — so a component mismatch marks a FOREIGN
	// conversation (a subagent-shaped query arriving while the parent is idle,
	//) that must run as a clean one-shot without touching this
	// record. The user component must always match; the assistant component is
	// compared only when BOTH sides carry one, so a record stamped on turn 1
	// (no assistant yet) still matches its own grown conversation and upgrades
	// to the two-component form on the next REUSE. Absent on records restored
	// from pre-3.1.1 markers → identity unknown, pre-fingerprint behavior.
	conversationFingerprint?: string;
	// Digest (history-digest.ts) of Pi's messages [0, cursor) as the bridge
	// imports them: the content Claude Code holds. Every cursor write carries
	// the digest of the slice it covers, and REUSE requires the slice to still
	// match, so a same-length rewrite of that history rebuilds instead of
	// resuming a stale transcript. Absent on records from before digests: the
	// next REUSE accepts the record once and stamps one.
	historyDigest?: string;
	// historyDigest of the one assistant message the record's query delivered
	// to Pi last, which Pi appends at index `cursor` and the next REUSE skips
	// past as already Claude's. Checked only then, and dropped once a cursor
	// write moves past it; absent when the query ended without delivering one.
	trailingAssistantDigest?: string;
	// Force the next syncSharedSession call down the REBUILD path. Set when
	// pi has mutated its messages array out from under us (compact, tree
	// navigation) or after an abort left the JSONL in an indeterminate state.
	// REBUILD wipes and rewrites the file to match pi's current history.
	needsRebuild?: boolean;
	// Why needsRebuild was set. The first mark's reason stays until a REBUILD
	// or a completed query replaces the record.
	rebuildReason?: RebuildMark;
	// Set ONLY after an abort. The killed CC subprocess may still be flushing
	// a late "[Request interrupted by user]" record to the session JSONL.
	// Reusing the same sessionId/path would race that orphan write into our
	// fresh file and break CC's parent-uuid chain on the next resume. When
	// this flag is set, REBUILD takes a fresh UUID and skips deleteSession
	// so the orphan writes land on a dead inode. Compact/tree do NOT set
	// this — there's no concurrent CC writer during those events, so
	// in-place rebuild (preserve UUID, deleteSession + createSession) is safe.
	forceRotate?: boolean;
	/** A parent's transcript: copy a verified prefix, never resume, rewrite or persist it as this session's. */
	inherited?: true;
}

// Claude session state is scoped to Pi's provider `sessionId`. Parent and child
// agents can load separate copies of the extension module while sharing the
// primary provider closure, so the lane registry must live on globalThis rather
// than in one module instance. The versioned symbol prevents an incompatible
// future store shape from being mistaken for this one.
interface SharedSessionLaneStoreV1 {
	defaultSession: SessionState | null;
	sessions: Map<string, SessionState | null>;
}

const SHARED_SESSION_LANES_SYMBOL = Symbol.for("kendex.pi.claude-bridge.shared-session-lanes.v1");

function sharedSessionLaneStore(): SharedSessionLaneStoreV1 {
	const host = globalThis as Record<symbol, unknown>;
	let store = host[SHARED_SESSION_LANES_SYMBOL] as SharedSessionLaneStoreV1 | undefined;
	if (!store) {
		store = { defaultSession: null, sessions: new Map() };
		host[SHARED_SESSION_LANES_SYMBOL] = store;
	}
	return store;
}

// Module state is read through functions, never `export let`: Pi's TypeScript
// loader does not keep reassigned exports live across modules, so an importer
// would keep the first session's API after /new or /reload.
let extensionApi: ExtensionAPI | undefined;
let piUI: ExtensionUIContext | undefined;

export function getExtensionApi(): ExtensionAPI | undefined {
	return extensionApi;
}

export function getSharedSession(): SessionState | null {
	const store = sharedSessionLaneStore();
	const sessionId = currentRequestLaneId();
	return sessionId === undefined
		? store.defaultSession
		: (store.sessions.get(sessionId) ?? null);
}

export function setSharedSession(next: SessionState | null): void {
	const store = sharedSessionLaneStore();
	const sessionId = currentRequestLaneId();
	if (sessionId === undefined) store.defaultSession = next;
	else store.sessions.set(sessionId, next);
}

export function deleteSharedSessionLane(sessionId: string | undefined): void {
	const store = sharedSessionLaneStore();
	if (sessionId === undefined) store.defaultSession = null;
	else store.sessions.delete(sessionId);
}

export function clearSharedSessionLanes(): void {
	const store = sharedSessionLaneStore();
	store.sessions.clear();
	store.defaultSession = null;
}

// The lane each pi session started in, keyed by its SessionManager. An in-memory
// session (`pi --no-session`) forks by mutating the SAME SessionManager's id
// before session_shutdown fires, so the live id there names the fork rather than
// the session being torn down, and the fallback to it would prune a live
// sibling. Keyed per manager (not one slot) so overlapping parent/child
// session_start events keep their own entries, and on globalThis like the
// registry above because session_start and session_shutdown can reach different
// module instances (`/reload` mid-session, a child agent's own copy) and both
// must see the same entry.
const STARTED_LANES_SYMBOL = Symbol.for("kendex.pi.claude-bridge.started-lanes.v1");

function startedLaneStore(): WeakMap<object, string> {
	const host = globalThis as Record<symbol, unknown>;
	let store = host[STARTED_LANES_SYMBOL] as WeakMap<object, string> | undefined;
	if (!store) {
		store = new WeakMap<object, string>();
		host[STARTED_LANES_SYMBOL] = store;
	}
	return store;
}

export function recordStartedLane(sessionManager: ExtensionContext["sessionManager"], sessionId: string, cwd: string): void {
	startedLaneStore().set(sessionManager, sessionId);
	notePiSessionStarted(sessionId, { cwd, manager: sessionManager });
}

/** The lane recorded at this manager's session_start, removed as it is read —
 *  one shutdown per start. Undefined when no start was recorded (the caller
 *  falls back to the manager's live id). */
export function takeStartedLane(sessionManager: object): string | undefined {
	const store = startedLaneStore();
	const sessionId = store.get(sessionManager);
	store.delete(sessionManager);
	if (sessionId !== undefined) notePiSessionEnded(sessionId);
	return sessionId;
}

// SessionManagers whose `/reload` shutdown found that a Claude Code child may
// still write the transcript Pi's marker names: a query still in the lane (RPC
// and print mode reload mid-response, and session_shutdown does not stop it),
// or a record marked forceRotate (an aborted or killed query detaches from the
// lane at once while its child is still exiting, and the shutdown cancels the
// persist that would have saved that mark). The reloaded copy's session_start
// then skips the restore, and the next prompt rebuilds into a new session id.
// On globalThis because the shutdown and the start reach different module
// copies.
const RELOADED_WITH_LIVE_WRITER_SYMBOL = Symbol.for("kendex.pi.claude-bridge.reloaded-with-live-writer.v1");

function reloadedWithLiveWriterStore(): WeakSet<object> {
	const host = globalThis as Record<symbol, unknown>;
	let store = host[RELOADED_WITH_LIVE_WRITER_SYMBOL] as WeakSet<object> | undefined;
	if (!store) {
		store = new WeakSet<object>();
		host[RELOADED_WITH_LIVE_WRITER_SYMBOL] = store;
	}
	return store;
}

export function noteReloadWithLiveWriter(sessionManager: object): void {
	reloadedWithLiveWriterStore().add(sessionManager);
}

/** Whether this manager's `/reload` shutdown found a possible live writer,
 *  removed as it is read: one start per shutdown. */
export function takeReloadWithLiveWriter(sessionManager: object): boolean {
	return reloadedWithLiveWriterStore().delete(sessionManager);
}

/** Force the next syncSharedSession down the REBUILD path (no-op without a
 *  session). `forceRotate` additionally rotates the session UUID — set it when
 *  a concurrent CC writer may still be flushing (abort, idle kill); see the
 *  field docs on SessionState. */
export function markSessionForRebuild(opts: { reason: RebuildMark; forceRotate?: boolean }): void {
	const sharedSession = getSharedSession();
	if (!sharedSession) return;
	// A record owed a rebuild vouches for no history (history-digest.ts), so
	// losing the mark alone cannot reopen warm reuse.
	const rebuildReason = (sharedSession.needsRebuild && sharedSession.rebuildReason) || opts.reason;
	setSharedSession({ ...sharedSession, needsRebuild: true, rebuildReason, historyDigest: UNVERIFIED_HISTORY_DIGEST, ...(opts.forceRotate ? { forceRotate: true } : {}) });
}

export function setExtensionApi(next: ExtensionAPI | undefined): void {
	extensionApi = next;
}

export function setPiUI(next: ExtensionUIContext | undefined): void {
	piUI = next;
}

export function safeNotify(message: string, level: "info" | "warning" | "error" = "warning"): boolean {
	if (!Boolean(piUI)) return false;
	try {
		piUI.notify(message, level);
		return true;
	} catch (error) {
		debug("notify failed:", error);
		return false;
	}
}

const RATE_LIMIT_NOTICES_SYMBOL = Symbol.for("kendex.pi.claude-bridge.rate-limit-notices.v1");

function rateLimitNotices(): WeakMap<object, Map<string, number | null>> {
	// SAFETY: this versioned symbol is owned here and stores only the notice map below.
	const host = globalThis as typeof globalThis & { [RATE_LIMIT_NOTICES_SYMBOL]?: WeakMap<object, Map<string, number | null>> };
	let notices = host[RATE_LIMIT_NOTICES_SYMBOL];
	if (!Boolean(notices)) {
		notices = new WeakMap<object, Map<string, number | null>>();
		host[RATE_LIMIT_NOTICES_SYMBOL] = notices;
	}
	return notices;
}

export function notifyRateLimitWarning(accountKey: string, state: RateLimitNoticeState, message: string): void {
	const recipient = piUI;
	if (!Boolean(recipient)) return;
	const notices = rateLimitNotices();
	const shown = notices.get(recipient);
	const key = JSON.stringify([accountKey, state.status, state.limitType]);
	if (Boolean(shown) && shown.get(key) === state.resetAtMs) return;
	if (!safeNotify(message, "warning")) return;
	const updated = Boolean(shown) ? shown : new Map<string, number | null>();
	updated.set(key, state.resetAtMs);
	notices.set(recipient, updated);
}

export function argKeys(args: Record<string, unknown> | undefined): string[] {
	return Object.keys(args ?? {}).sort();
}

/** How many argument properties a call has. Logs and diag entries carry this
 *  instead of the names: a record-shaped argument makes its property names
 *  free text of the caller's. */
export function argKeyCount(args: Record<string, unknown> | undefined): number {
	return Object.keys(args ?? {}).length;
}

export function safeToolCallSummary(calls: Array<{ id: string; toolName: string; arguments?: Record<string, unknown> }>): Array<{ id: string; toolName: string; argKeyCount: number }> {
	return calls.map((call) => ({ id: call.id, toolName: call.toolName, argKeyCount: argKeyCount(call.arguments) }));
}

export const INTEGRITY_CUSTOM_TYPE = "claude-bridge-integrity";

/**
 * Persist a bridge integrity event into the pi session transcript.
 *
 * The diag log and a piUI toast both die with the machine or render cycle, so
 * they cannot support analysis from the session alone. A `CustomEntry` persists
 * the record in the same way the
 * connector-call audit does — persisted, never part of built context, never
 * dispatchable by pi's agent loop. Payloads must stay compact metadata (ids,
 * counts, tool names), never tool output.
 *
 * Never throws; returns whether the entry was appended (false outside a pi
 * session — tests, embedded hosts without extensionApi).
 */
export function appendIntegrityEntry(label: string, data: Record<string, unknown>): boolean {
	try {
		if (!extensionApi) return false;
		extensionApi.appendEntry(INTEGRITY_CUSTOM_TYPE, { label, at: new Date().toISOString(), ...data });
		return true;
	} catch (error) {
		debug("appendIntegrityEntry failed:", error);
		return false;
	}
}

function compactToolNameSummary(names: Array<{ name: string; count: number }>, limit = 12): string[] {
	const shown = names.slice(0, limit).map(({ name, count }) => count > 1 ? `${name}×${count}` : name);
	if (names.length > limit) shown.push(`+${names.length - limit} more`);
	return shown;
}

const OTHER_BRANCH = "tool_results_on_other_branch";
const MISSING_RESULT = "repair_tool_pairing_synthetic_results";
const repairEntry = z.object({
	label: z.enum([OTHER_BRANCH, MISSING_RESULT]),
	sampledToolCallIds: z.array(z.string()),
});

function recordedResultIds(entries: SessionEntry[]): Set<string> {
	const ids = new Set<string>();
	for (const entry of entries) {
		if (entry.type === "message" && entry.message.role === "toolResult") ids.add(entry.message.toolCallId);
	}
	return ids;
}

// Check the raw branch because a context edit can hide a result from Claude
// even when Pi recorded it on the active branch.
function toolRepairHistory(sanitizedIds: ReadonlyMap<string, string>) {
	const elsewhere = new Set<string>();
	const reported = { [OTHER_BRANCH]: new Set<string>(), [MISSING_RESULT]: new Set<string>() };
	const session = livePiSession(currentRequestLaneId());
	if (session === undefined) return { elsewhere, reported };

	const entries = session.manager.getEntries();
	const allResults = recordedResultIds(entries);
	const activeResults = recordedResultIds(session.manager.getBranch());
	for (const [raw, id] of sanitizedIds) {
		if (allResults.has(raw) && !activeResults.has(raw)) elsewhere.add(id);
	}
	for (const entry of entries) {
		if (entry.type !== "custom" || entry.customType !== INTEGRITY_CUSTOM_TYPE) continue;
		const prior = repairEntry.safeParse(entry.data);
		if (!prior.success) continue;
		for (const id of prior.data.sampledToolCallIds) reported[prior.data.label].add(id);
	}
	return { elsewhere, reported };
}

interface RepairContext {
	cwd: string | undefined;
	messageCount: number;
	anthropicMessageCount: number;
	sessionId: string;
	jsonlPath: string;
}

/** Report each gap once per Pi session and cause, even across tree navigation. */
export function reportSyntheticToolResultRepair(missing: MissingToolResult[], sanitizedIds: ReadonlyMap<string, string>, context: RepairContext): void {
	try {
		const { elsewhere, reported } = toolRepairHistory(sanitizedIds);
		const cause = (id: string) => elsewhere.has(id) ? OTHER_BRANCH : MISSING_RESULT;
		for (const label of [OTHER_BRANCH, MISSING_RESULT] as const) {
			const group = missing.filter(({ id }) => cause(id) === label);
			if (!group.length) continue;
			const sample = group.slice(0, 50);
			diagDump(label, {
				count: group.length,
				toolNames: summarizeMissingToolNames(group),
				sampledToolCallIds: sample.map((item) => item.id),
				missing: sample,
				...context,
			});
			const fresh = group.filter(({ id }) => !reported[label].has(id));
			if (!fresh.length) continue;
			const toolNames = summarizeMissingToolNames(fresh);
			appendIntegrityEntry(label, { count: fresh.length, toolNames, sampledToolCallIds: fresh.map(({ id }) => id) });
			const piNames = toolNames.map(({ name, count }) => ({ name: mapToolName(name), count }));
			const tools = compactToolNameSummary(piNames).join(", ");
			if (label === OTHER_BRANCH) {
				safeNotify(`Claude bridge: Pi recorded tool output on another branch (${tools}). Claude will continue without it.`, "info");
			} else {
				noteAnomaly(label);
				safeNotify(`Claude bridge: No output was available to Claude for ${tools}. Check for side effects before retrying. For details, ${diagGuidance()}.`, "warning");
			}
		}
	} catch (error) {
		debug("reportSyntheticToolResultRepair failed:", error);
	}
}

/** Why a tool-result delivery mismatch is reported. */
export type ToolResultMismatchReason = "session_compact" | "session_tree" | "abort" | "query teardown" | "unmatched tool result";

export function reportToolResultMismatch(
	queryCtx: QueryContext,
	reason: ToolResultMismatchReason,
	cwd: string | undefined,
	opts: { expectedInterruption?: boolean; forceRotate?: boolean } = {},
): boolean {
	try {
		if (queryCtx.reportedToolResultMismatch) return false;
		const progress = queryCtx.toolResultProgress();
		const hasMismatch = progress.expectedCount > 0
			? progress.unresolvedIds.length > 0 || progress.waitingCount > 0 || progress.queuedCount > 0 || progress.unmatchedResultCount > 0
			: progress.waitingCount > 0 || progress.queuedCount > 0 || progress.unmatchedResultCount > 0;
		if (!hasMismatch) return false;
		queryCtx.reportedToolResultMismatch = true;
		// The single choke point every mismatch path funnels through (abort,
		// unmatched result, stream-idle, teardown). A context with no claim on
		// the shared record (a foreign one-shot or a quarantined query)
		// still gets the full diagnostics below, but its unresolved tool state is
		// its own — marking the PARENT's record needsRebuild/forceRotate here
		// would flush the parent's prompt cache for a query that never touched
		// its session.
		if (!queryCtx.detachedFromSharedSession) {
			markSessionForRebuild({
				reason: reason === "abort" ? "abort" : reason === "session_compact" || reason === "session_tree" ? "history-replaced" : "tool-results-outstanding",
				forceRotate: opts.forceRotate,
			});
		}
		// A user abort interrupting in-flight tool calls is expected teardown, not
		// an integrity fault: mark the rebuild but skip the diag dump and toast.
		if (opts.expectedInterruption) {
			debug(
				`tool result delivery interrupted as expected during ${reason}; ` +
				`delivered=${progress.deliveredCount}/${progress.expectedCount} ` +
				`resolved=${progress.resolvedCount}/${progress.expectedCount} ` +
				`waiting=${progress.waitingCount} queued=${progress.queuedCount}`,
			);
			return true;
		}
		const toolNameSummary = compactToolNameSummary(progress.toolNames);
		const sharedSession = getSharedSession();
		diagDump("tool_result_delivery_mismatch", {
			reason,
			cwd,
			progress,
			activeQueryExists: queryCtx.activeQuery !== null,
			detachedFromSharedSession: queryCtx.detachedFromSharedSession,
			sharedSession: sharedSession ? {
				sessionId: sharedSession.sessionId.slice(0, 8),
				cursor: sharedSession.cursor,
				needsRebuild: sharedSession.needsRebuild === true,
				forceRotate: sharedSession.forceRotate === true,
			} : null,
		});
		noteAnomaly("tool_result_delivery_mismatch");
		appendIntegrityEntry("tool_result_delivery_mismatch", {
			reason,
			toolNames: progress.toolNames,
			expectedCount: progress.expectedCount,
			deliveredCount: progress.deliveredCount,
			resolvedCount: progress.resolvedCount,
			waitingIds: progress.waitingIds,
			queuedIds: progress.queuedIds,
			unmatchedResultIds: progress.unmatchedResultIds,
		});
		safeNotify(
			`Claude bridge: tool result delivery interrupted during ${reason}; ` +
			`delivered ${progress.deliveredCount}/${progress.expectedCount}, resolved ${progress.resolvedCount}/${progress.expectedCount}, ` +
			`waiting=${progress.waitingCount}, queued=${progress.queuedCount}, unmatched=${progress.unmatchedResultCount}` +
			`${toolNameSummary.length ? `, tools=${toolNameSummary.join(", ")}` : ""}. ` +
			(queryCtx.detachedFromSharedSession
				? `Detached one-shot query — shared Claude session record left untouched; ${diagGuidance()}.`
				: `Claude session will rebuild before the next turn; ${diagGuidance()}.`),
			"error",
		);
		return true;
	} catch (error) {
		debug("reportToolResultMismatch failed:", error);
		return false;
	}
}

export function __testSetBridgeIntegrityState(state: { ui?: Pick<ExtensionUIContext, "notify"> | null; sharedSession?: SessionState | null }): void {
	if ("ui" in state) piUI = state.ui as ExtensionUIContext | undefined;
	if ("sharedSession" in state) {
		if (currentRequestLaneId() !== undefined) setSharedSession(state.sharedSession ?? null);
		else {
			clearSharedSessionLanes();
			sharedSessionLaneStore().defaultSession = state.sharedSession ?? null;
		}
	}
}

export function __testGetBridgeIntegrityState(): { sharedSession: SessionState | null } {
	return { sharedSession: getSharedSession() };
}

export function __testSharedSessionLaneCount(): number {
	return sharedSessionLaneStore().sessions.size;
}

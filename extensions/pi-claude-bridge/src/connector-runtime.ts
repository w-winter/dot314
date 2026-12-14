// The first query needs a synchronous snapshot while the live inventory request runs.
import { createHmac } from "node:crypto";
import { readFileSync as nodeReadFileSync } from "node:fs";
import { connectorCacheScopeKey, readCachedConnectors, scopeKeyFor, writeCachedConnectors } from "./connector-cache.ts";
import { listAccountConnectors, resolveClaudeOAuth, type ClaudeOAuthCredentials } from "./connector-inventory.ts";
import { connectorMcpServers } from "./connectors.ts";
import { debug } from "./debug.ts";

// Read a credential file, treating any read error as "absent" — a missing or
// unreadable candidate must fall through to the next one, not abort resolution.
export function readCredentialFile(path: string): string | undefined {
	try {
		return nodeReadFileSync(path, "utf8");
	} catch {
		return undefined;
	}
}

type InventoryState =
	| { status: "pending"; login: string }
	| { status: "ready"; login: string; servers: ReturnType<typeof connectorMcpServers> }
	| { status: "failed"; login: string; at: number };

const inventories = new Map<string, InventoryState>();

// Deadline on the inventory round trip. Without one, a hung claude.ai request
// held the pending flag forever — same budget as the account-host probe's
// ACCOUNT_PROBE_DEADLINE_MS.
const CONNECTOR_PRIME_TIMEOUT_MS = 10_000;
const CONNECTOR_PRIME_FAILURE_COOLDOWN_MS = 60_000;

/** Overrides for tests; production callers use the defaults. */
export type PrimeConnectorOverrides = {
	timeoutMs?: number;
	failureCooldownMs?: number;
	now?: () => number;
};

// Credential resolution env for a selected scope: managed requests always pass
// their RESOLVED dir (accountSessionScope), so the parent's CLAUDE_CONFIG_DIR
// never leaks into another profile's lookup; legacy passes undefined and keeps
// the process-env rule.
export function connectorCredentialEnv(claudeConfigDir: string | undefined = process.env.CLAUDE_CONFIG_DIR): NodeJS.ProcessEnv {
	const env = { ...process.env };
	if (claudeConfigDir?.trim()) env.CLAUDE_CONFIG_DIR = claudeConfigDir.trim();
	else delete env.CLAUDE_CONFIG_DIR;
	return env;
}

// The bearer selects the inventory even if a switcher updates account metadata later.
// Token rotation also invalidates the cache. Neither credentials nor personal data are stored.
function loginDigest(credentials: ClaudeOAuthCredentials): string {
	const { accessToken, organizationUuid, accountUuid, emailAddress } = credentials;
	return createHmac("sha256", accessToken).update(JSON.stringify(["connector-inventory", organizationUuid, accountUuid, emailAddress])).digest("hex");
}

async function refreshInventory(
	scope: string,
	env: NodeJS.ProcessEnv,
	credentials: ClaudeOAuthCredentials,
	pending: Extract<InventoryState, { status: "pending" }>,
	{ now = Date.now, timeoutMs = CONNECTOR_PRIME_TIMEOUT_MS }: PrimeConnectorOverrides,
): Promise<void> {
	const { login } = pending;
	try {
		const inventory = await listAccountConnectors({ credentials, signal: AbortSignal.timeout(timeoutMs) });
		if (inventories.get(scope) !== pending) return;
		const current = resolveClaudeOAuth(readCredentialFile, env);
		if (!Boolean(current) || loginDigest(current) !== login) {
			inventories.delete(scope);
			debug("connectors: discarded inventory after a login change");
			return;
		}
		if (!inventory.ok) {
			inventories.set(scope, { status: "failed", login, at: now() });
			debug("connectors: inventory request failed, waiting before retry");
			return;
		}
		const servers = connectorMcpServers(inventory);
		inventories.set(scope, { status: "ready", login, servers });
		writeCachedConnectors(inventory.connectors, scope, login);
		debug("connectors: refreshed inventory", { count: Object.keys(servers).length });
	} catch (error) {
		if (inventories.get(scope) !== pending) return;
		inventories.set(scope, { status: "failed", login, at: now() });
		debug("connectors: inventory lookup failed", error instanceof Error ? error.name : "unknown");
	}
}

/** Deduplicate pending requests and apply failure cooldowns only to the same login. */
function inventoryFor(claudeConfigDir: string | undefined, overrides: PrimeConnectorOverrides): InventoryState | undefined {
	const env = connectorCredentialEnv(claudeConfigDir);
	const scope = connectorCacheScopeKey(env);
	const credentials = resolveClaudeOAuth(readCredentialFile, env);
	if (!Boolean(credentials)) {
		inventories.delete(scope);
		return undefined;
	}
	const login = loginDigest(credentials);
	const state = inventories.get(scope);
	if (Boolean(state) && state.login === login) {
		if (state.status !== "failed") return state;
		const now = overrides.now ?? Date.now;
		if (now() - state.at < (overrides.failureCooldownMs ?? CONNECTOR_PRIME_FAILURE_COOLDOWN_MS)) return state;
	}
	const pending: InventoryState = { status: "pending", login };
	inventories.set(scope, pending);
	void refreshInventory(scope, env, credentials, pending, overrides);
	return pending;
}

export function primeConnectorServers(claudeConfigDir?: string, overrides: PrimeConnectorOverrides = {}): void {
	inventoryFor(claudeConfigDir, overrides);
}

/** Return only declarations verified against the credentials in this query's directory. */
export function connectorServersSnapshot(claudeConfigDir: string | undefined = process.env.CLAUDE_CONFIG_DIR): ReturnType<typeof connectorMcpServers> {
	const state = inventoryFor(claudeConfigDir, {});
	if (!Boolean(state)) return {};
	if (state.status === "ready") return state.servers;
	const cached = readCachedConnectors(scopeKeyFor(claudeConfigDir), state.login);
	if (!Boolean(cached)) return {};
	return connectorMcpServers({ ok: true, complete: true, connectors: cached });
}

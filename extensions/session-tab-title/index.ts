import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Value } from "typebox/value";

type TerminalListResponse = {
	result?: {
		terminals?: Array<{
			handle?: unknown;
			leafId?: unknown;
		}>;
	};
};

function leafIdFromPaneKey(paneKey: string): string {
	const separatorIndex = paneKey.indexOf(":");
	const leafId = paneKey.slice(separatorIndex + 1).trim();
	if (separatorIndex < 1 || !leafId) {
		throw new Error(`Invalid Orca pane key: ${paneKey}`);
	}
	return leafId;
}

function terminalHandleForLeaf(stdout: string, leafId: string): string {
	const response = JSON.parse(stdout) as TerminalListResponse;
	const terminal = response.result?.terminals?.find((candidate) => candidate.leafId === leafId);
	if (typeof terminal?.handle !== "string") {
		throw new Error(`Orca did not return a terminal for pane ${leafId}`);
	}
	return terminal.handle;
}

/** Rex leaves window_id out for a pane detached from every tab. */
const RexInspectedBlock = Type.Object({ block: Type.Object({ window_id: Type.String() }) });

function windowIdFromBlock(stdout: string, block: string): string {
	const reply: unknown = JSON.parse(stdout);
	if (!Value.Check(RexInspectedBlock, reply)) {
		throw new Error(`Rex reports no tab for pane ${block}`);
	}
	return reply.block.window_id;
}

export default function (pi: ExtensionAPI): void {
	const paneKey = process.env.ORCA_PANE_KEY;
	const rexBlock = process.env.REX_BLOCK;
	if (paneKey) {
		registerTitleSync(pi, "Orca", orcaTabRenamer(pi, leafIdFromPaneKey(paneKey)));
	} else if (rexBlock) {
		registerTitleSync(pi, "Rex", rexTabRenamer(pi, rexBlock));
	}
}

/** Rex sets REX_BLOCK to the terminal's pane; rename the tab (Rex window) that holds it. */
function rexTabRenamer(pi: ExtensionAPI, block: string): (sessionName: string) => Promise<void> {
	return async (sessionName) => {
		const inspectResult = await pi.exec("rex", ["block", "inspect", block, "--json"], { timeout: 2_000 });
		if (inspectResult.code !== 0) {
			throw new Error(inspectResult.stderr.trim() || "rex block inspect failed");
		}

		const windowId = windowIdFromBlock(inspectResult.stdout, block);
		// `--` keeps a name such as "--help" from being read as an option.
		const renameResult = await pi.exec("rex", ["window", "rename", windowId, "--", sessionName], { timeout: 2_000 });
		if (renameResult.code !== 0) {
			throw new Error(renameResult.stderr.trim() || "rex window rename failed");
		}
	};
}

function orcaTabRenamer(pi: ExtensionAPI, leafId: string): (sessionName: string) => Promise<void> {
	return async (sessionName) => {
		const listResult = await pi.exec("orca", ["terminal", "list", "--worktree", "active", "--json"], {
			timeout: 2_000,
		});
		if (listResult.code !== 0) {
			throw new Error(listResult.stderr.trim() || "Orca terminal list failed");
		}

		const terminalHandle = terminalHandleForLeaf(listResult.stdout, leafId);
		const renameResult = await pi.exec(
			"orca",
			["terminal", "rename", "--terminal", terminalHandle, "--title", sessionName, "--json"],
			{ timeout: 2_000 },
		);
		if (renameResult.code !== 0) {
			throw new Error(renameResult.stderr.trim() || "Orca terminal rename failed");
		}
	};
}

function registerTitleSync(
	pi: ExtensionAPI,
	terminalName: "Orca" | "Rex",
	renameTab: (sessionName: string) => Promise<void>,
): void {
	async function syncTitle(sessionName: string | undefined, ctx: ExtensionContext): Promise<void> {
		const namedSession = sessionName?.trim();
		if (!namedSession) return;

		try {
			await renameTab(namedSession);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			ctx.ui.notify(`Could not rename ${terminalName} tab: ${message}`, "warning");
		}
	}

	pi.on("session_start", async (_event, ctx) => {
		await syncTitle(pi.getSessionName(), ctx);
	});

	pi.on("session_info_changed", async (event, ctx) => {
		await syncTitle(event.name, ctx);
	});
}

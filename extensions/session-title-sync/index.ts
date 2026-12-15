import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Value } from "typebox/value";

/** Orca lists each live terminal with its runtime handle and the leaf ID of the pane it fills. */
const OrcaTerminalList = Type.Object({
	result: Type.Object({
		terminals: Type.Array(Type.Object({ handle: Type.String(), leafId: Type.String() })),
	}),
});

function leafIdFromPaneKey(paneKey: string): string {
	const separatorIndex = paneKey.indexOf(":");
	const leafId = paneKey.slice(separatorIndex + 1).trim();
	if (separatorIndex < 1 || !leafId) {
		throw new Error(`Invalid Orca pane key: ${paneKey}`);
	}
	return leafId;
}

function terminalHandleForLeaf(stdout: string, leafId: string): string {
	const reply: unknown = JSON.parse(stdout);
	if (!Value.Check(OrcaTerminalList, reply)) {
		throw new Error("Orca returned an unexpected terminal list");
	}
	const terminal = reply.result.terminals.find((candidate) => candidate.leafId === leafId);
	if (!terminal) {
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

/** Writes the titles of the Pi pane and of the tab that holds it, in one terminal app. */
type PaneTitles = {
	/** Sets the pane's own title; an empty title restores the app's automatic title. */
	setPaneTitle(title: string): Promise<void>;
	setTabTitle(title: string): Promise<void>;
};

const CLI_TIMEOUT_MS = 2_000;

/** Runs a terminal app's CLI and returns its stdout, or throws its stderr. */
async function execOrThrow(pi: ExtensionAPI, command: string, args: string[], failure: string): Promise<string> {
	const result = await pi.exec(command, args, { timeout: CLI_TIMEOUT_MS });
	if (result.code !== 0) {
		throw new Error(result.stderr.trim() || failure);
	}
	return result.stdout;
}

export default function (pi: ExtensionAPI): void {
	const paneKey = process.env.ORCA_PANE_KEY;
	const rexBlock = process.env.REX_BLOCK;
	if (paneKey) {
		registerTitleSync(pi, "Orca", orcaPaneTitles(pi, leafIdFromPaneKey(paneKey)));
	} else if (rexBlock) {
		registerTitleSync(pi, "Rex", rexPaneTitles(pi, rexBlock));
	}
}

/** Rex sets REX_BLOCK to the terminal's pane; its tab is the Rex window that holds it. */
function rexPaneTitles(pi: ExtensionAPI, block: string): () => Promise<PaneTitles> {
	return async () => ({
		// `--` keeps a name such as "--help" from being read as an option.
		setPaneTitle: async (title) => {
			await execOrThrow(pi, "rex", ["block", "rename", block, "--", title], "rex block rename failed");
		},
		setTabTitle: async (title) => {
			const inspected = await execOrThrow(pi, "rex", ["block", "inspect", block, "--json"], "rex block inspect failed");
			const windowId = windowIdFromBlock(inspected, block);
			await execOrThrow(pi, "rex", ["window", "rename", windowId, "--", title], "rex window rename failed");
		},
	});
}

/** Orca's runtime issues terminal handles, so each sync looks the pane up again by its durable leaf ID. */
function orcaPaneTitles(pi: ExtensionAPI, leafId: string): () => Promise<PaneTitles> {
	return async () => {
		const listed = await execOrThrow(
			pi,
			"orca",
			["terminal", "list", "--worktree", "active", "--json"],
			"Orca terminal list failed",
		);
		const terminalHandle = terminalHandleForLeaf(listed, leafId);
		const setTitle = (subcommand: "set-pane-title" | "rename") => async (title: string) => {
			const args = ["terminal", subcommand, "--terminal", terminalHandle, "--title", title, "--json"];
			await execOrThrow(pi, "orca", args, `Orca terminal ${subcommand} failed`);
		};
		return { setPaneTitle: setTitle("set-pane-title"), setTabTitle: setTitle("rename") };
	};
}

function registerTitleSync(
	pi: ExtensionAPI,
	terminalName: "Orca" | "Rex",
	resolvePaneTitles: () => Promise<PaneTitles>,
): void {
	async function syncTitles(sessionName: string | undefined, ctx: ExtensionContext): Promise<void> {
		const title = sessionName?.trim() ?? "";
		try {
			const titles = await resolvePaneTitles();
			// An unnamed session clears a title an earlier session left on this pane; the tab keeps the latest name.
			await titles.setPaneTitle(title);
			if (title) await titles.setTabTitle(title);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			ctx.ui.notify(`Could not set ${terminalName} pane or tab title: ${message}`, "warning");
		}
	}

	pi.on("session_start", async (_event, ctx) => {
		await syncTitles(pi.getSessionName(), ctx);
	});

	pi.on("session_info_changed", async (event, ctx) => {
		await syncTitles(event.name, ctx);
	});
}

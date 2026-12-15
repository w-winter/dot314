import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type Event = { name?: string };
type Context = {
	ui: {
		notify(message: string, level: "warning"): void;
	};
};
type Handler = (event: Event, ctx: Context) => Promise<void>;

const ORIGINAL_ORCA_PANE_KEY = process.env.ORCA_PANE_KEY;
const ORIGINAL_REX_BLOCK = process.env.REX_BLOCK;

function createHarness(sessionName: string | undefined) {
	const handlers = new Map<string, Handler>();
	const execCalls: Array<{ command: string; args: string[] }> = [];
	const notifications: string[] = [];
	const pi = {
		on(event: string, handler: Handler): void {
			handlers.set(event, handler);
		},
		getSessionName: () => sessionName,
		exec: async (command: string, args: string[]) => {
			execCalls.push({ command, args });
			if (command === "rex" && args[1] === "inspect") {
				return { code: 0, stdout: JSON.stringify({ block: { window_id: "window:tab" } }), stderr: "" };
			}
			if (args[1] === "list") {
				return {
					code: 0,
					stdout: JSON.stringify({
						result: {
							terminals: [
								{ handle: "other-handle", leafId: "other-leaf", tabId: "other-tab" },
								{ handle: "target-handle", leafId: "target-leaf", tabId: "reminted-tab" },
							],
						},
					}),
					stderr: "",
				};
			}
			return { code: 0, stdout: "{}", stderr: "" };
		},
	} as unknown as ExtensionAPI;
	const ctx: Context = {
		ui: {
			notify(message: string): void {
				notifications.push(message);
			},
		},
	};

	return { ctx, execCalls, handlers, notifications, pi };
}

async function loadExtension() {
	process.env.ORCA_PANE_KEY = "stale-tab:target-leaf";
	const moduleUrl = new URL(`./index.ts?test=${Date.now()}`, import.meta.url);
	return (await import(moduleUrl.href)).default as (pi: ExtensionAPI) => void;
}

afterEach(() => {
	if (ORIGINAL_ORCA_PANE_KEY === undefined) {
		delete process.env.ORCA_PANE_KEY;
	} else {
		process.env.ORCA_PANE_KEY = ORIGINAL_ORCA_PANE_KEY;
	}
	if (ORIGINAL_REX_BLOCK === undefined) {
		delete process.env.REX_BLOCK;
	} else {
		process.env.REX_BLOCK = ORIGINAL_REX_BLOCK;
	}
});

test("session start in Rex titles the Pi pane and the tab that holds it", async () => {
	const extension = await loadExtension();
	delete process.env.ORCA_PANE_KEY;
	process.env.REX_BLOCK = "block:pi";
	const harness = createHarness(" active session ");
	extension(harness.pi);

	await harness.handlers.get("session_start")?.({}, harness.ctx);

	assert.deepEqual(harness.execCalls, [
		{ command: "rex", args: ["block", "rename", "block:pi", "--", "active session"] },
		{ command: "rex", args: ["block", "inspect", "block:pi", "--json"] },
		{ command: "rex", args: ["window", "rename", "window:tab", "--", "active session"] },
	]);
	assert.deepEqual(harness.notifications, []);
});

test("session start titles the Orca pane and its tab after the tab id is reminted", async () => {
	const extension = await loadExtension();
	const harness = createHarness(" active session ");
	extension(harness.pi);

	await harness.handlers.get("session_start")?.({}, harness.ctx);

	assert.deepEqual(harness.execCalls.slice(-2), [
		{
			command: "orca",
			args: ["terminal", "set-pane-title", "--terminal", "target-handle", "--title", "active session", "--json"],
		},
		{
			command: "orca",
			args: ["terminal", "rename", "--terminal", "target-handle", "--title", "active session", "--json"],
		},
	]);
	assert.deepEqual(harness.notifications, []);
});

test("a session without a name restores the pane's automatic title and leaves the tab alone", async () => {
	const extension = await loadExtension();
	const harness = createHarness("initial");
	extension(harness.pi);
	const handler = harness.handlers.get("session_info_changed");
	assert.ok(handler);

	await handler({ name: "renamed" }, harness.ctx);
	const callsAfterRename = harness.execCalls.length;
	await handler({ name: "  " }, harness.ctx);

	const callsForUnnamed = harness.execCalls.slice(callsAfterRename);
	assert.deepEqual(callsForUnnamed.at(-1), {
		command: "orca",
		args: ["terminal", "set-pane-title", "--terminal", "target-handle", "--title", "", "--json"],
	});
	assert.equal(callsForUnnamed.some((call) => call.args[1] === "rename"), false);
});

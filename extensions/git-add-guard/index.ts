import { accessSync, constants } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	createLocalBashOperations,
	type ExtensionAPI,
	isToolCallEventType,
	SettingsManager,
	type ToolCallEvent,
} from "@earendil-works/pi-coding-agent";

import { absoluteAdd, stagingCommand } from "../../scripts/stage-guard/git-command.ts";

const bin = resolve(dirname(fileURLToPath(import.meta.url)), "../../bin");
const shim = join(bin, "git");
const quotedShim = "'" + shim.replaceAll("'", "'\"'\"'") + "'";

function rewrite(command: string) {
	const direct = /^\s*['"]?(?:git|\/usr\/bin\/git|\/opt\/homebrew\/bin\/git)['"]?(?=\s)/.exec(command);
	if (!direct) return;
	const tail = command.slice(direct[0].length);
	if (!stagingCommand(tail)) return;
	return quotedShim + tail;
}

function intercept(event: ToolCallEvent) {
	if (isToolCallEventType<"exec", { code: string }>("exec", event)) return absoluteAdd(event.input.code);
	if (isToolCallEventType<"exec_command", { cmd: string }>("exec_command", event)) {
		if (absoluteAdd(event.input.cmd)) return true;
		const guarded = rewrite(event.input.cmd);
		if (guarded) event.input.cmd = guarded;
	}
	if (isToolCallEventType("bash", event)) {
		if (absoluteAdd(event.input.command)) return true;
		const guarded = rewrite(event.input.command);
		if (guarded) event.input.command = guarded;
	}
	return false;
}

export default function gitAddGuard(pi: ExtensionAPI) {
	accessSync(shim, constants.X_OK);
	process.env.PI_STAGE_GUARD_BIN = bin;
	const paths = process.env.PATH?.split(delimiter) ?? [];
	process.env.PATH = [bin, ...paths.filter((path) => path !== bin)].join(delimiter);

	pi.on("tool_call", (event) => {
		if (intercept(event)) {
			return { block: true, reason: "An absolute Git executable bypasses Stage Guard. Use git add -- <paths>." };
		}
	});
	pi.on("user_bash", (event) => {
		const guarded = rewrite(event.command);
		if (!guarded) return;
		const shellPath = SettingsManager.inMemory(pi.getSettings()).getShellPath();
		const local = createLocalBashOperations({ shellPath });
		return {
			operations: {
				exec(command, cwd, options) {
					// Pi prepends shellCommandPrefix after dispatching user_bash.
					if (command !== event.command && !command.endsWith("\n" + event.command)) {
						throw new Error("Cannot identify the requested Git command in Pi's shell input.");
					}
					return local.exec(command.slice(0, -event.command.length) + guarded, cwd, options);
				},
			},
		};
	});
}

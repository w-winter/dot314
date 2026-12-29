import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { discoverAndLoadExtensions } from "@earendil-works/pi-coding-agent";

const root = resolve(import.meta.dirname, "../../..");
const shim = join(root, "bin/git");

test("Pi routes staging to the checkout's Git shim and keeps ordinary commands intact", async (t) => {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "git-add-guard-")));
	const original = { ...process.env };
	process.env.PI_CODING_AGENT_DIR = dir;
	t.after(() => {
		rmSync(dir, { recursive: true, force: true });
		process.env = original;
	});
	const loaded = await discoverAndLoadExtensions([join(root, "extensions/git-add-guard")], dir, dir);
	assert.deepEqual(loaded.errors, []);
	loaded.runtime.getSettings = () => ({});
	const [extension] = loaded.extensions;
	const tool = extension.handlers.get("tool_call")?.[0];
	const user = extension.handlers.get("user_bash")?.[0];
	assert.ok(tool);
	assert.ok(user);

	for (const executable of ["/usr/bin/git", "/opt/homebrew/bin/git"]) {
		for (const invocation of ["add", "-C 'with spaces' -c color.ui=false add", "-C . stage"]) {
			const command = '"' + executable + '" ' + invocation + " -- file.ts";
			for (
				const event of [
					{
						toolName: "exec",
						input: { code: "await tools.exec_command({ cmd: " + JSON.stringify(command) + " })" },
					},
					{ toolName: "exec_command", input: { cmd: command } },
					{ toolName: "bash", input: { command } },
				]
			) {
				assert.partialDeepStrictEqual(await tool(event), { block: true }, command);
			}
		}
		assert.equal(await tool({ toolName: "bash", input: { command: executable + " status" } }), undefined);
	}

	const command = "git -C . add -- 'with spaces.md'";
	const input = { command };
	await tool({ toolName: "bash", input });
	assert.equal(input.command, "'" + shim + "' -C . add -- 'with spaces.md'");
	const nested = { cmd: "git -C . add -- file.md" };
	await tool({ toolName: "exec_command", input: nested });
	assert.ok(nested.cmd.includes(shim));
	assert.equal(await user({ command: "git status" }), undefined);
	assert.equal(await user({ command: "echo git add file.ts" }), undefined);
	execFileSync("git", ["init", "-q"], { cwd: dir });
	writeFileSync(join(dir, "with spaces.md"), "hello\n");
	const interactive = async (command: string, expected: number, prefix = "") => {
		const result = await user({ command });
		assert.ok(result instanceof Object && "operations" in result);
		const ops = result.operations;
		assert.ok(ops instanceof Object && "exec" in ops && ops.exec instanceof Function);
		const output: Buffer[] = [];
		const execution = await ops.exec(prefix + command, dir, { onData: (data: Buffer) => output.push(data) });
		const text = Buffer.concat(output).toString();
		assert.equal(execution.exitCode, expected, text);
		return text;
	};
	const systemBin = "/usr/bin/";
	await interactive(systemBin + command, 0);
	assert.equal(
		execFileSync("git", ["diff", "--cached", "--name-only"], { cwd: dir, encoding: "utf8" }),
		"with spaces.md\n",
	);

	const child = join(dir, "child");
	mkdirSync(child);
	execFileSync("git", ["init", "-q"], { cwd: child });
	for (const repo of [dir, child]) writeFileSync(join(repo, "note.md"), "hello\n");
	const shellPath = join(dir, "shell");
	writeFileSync(shellPath, '#!/bin/sh\necho configured\nexec /bin/bash "$@"\n', { mode: 0o755 });
	loaded.runtime.getSettings = () => ({ shellPath });
	assert.match(await interactive("git add -- note.md", 0, "cd child\n"), /configured/);
	assert.equal(execFileSync("git", ["show", ":note.md"], { cwd: child, encoding: "utf8" }), "hello\n");
	await interactive(systemBin + "git -C . add -A", 2);

	const init = 'export PATH="$PI_STAGE_GUARD_BIN:$PATH"\n';
	writeFileSync(join(dir, ".bash_profile"), init);
	writeFileSync(join(dir, ".zlogin"), init);
	for (const shell of ["/bin/bash", "/bin/zsh"]) {
		for (const mode of ["-c", "-lc"]) {
			const git = execFileSync(shell, [mode, "command -v git"], {
				cwd: dir,
				encoding: "utf8",
				env: { ...process.env, HOME: dir, ZDOTDIR: dir },
			});
			assert.equal(git.trim(), shim, shell + " " + mode);
		}
	}
});

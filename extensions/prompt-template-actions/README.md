# prompt-template-actions

An adapter that lets [Pi Prompt Template Model](https://github.com/w-winter/pi-prompt-template-model) count file operations and shell commands executed inside [Pi Codex Conversion](https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/main/pi/extensions/codex-conversion) `exec` and `wait` cells. Loops with convergence enabled continue after any tracked file change inside a cell and stop after a read-only pass. Loop summaries, `/chain-prompts` summaries, `--fresh` and boomerang tree summaries, and programmatic prompt-invocation events use those records to report modified paths, files read, and commands run.

## How it works

The adapter wraps the view of session history passed to Pi Prompt Template Model through commands, `session_start`, and `session_before_tree`. In that read-only view, nested file operations tracked by [files-touched](../../packages/pi-files-touched/README.md) and nested `bash` or `exec_command` calls recorded by Pi appear as `read`, `edit`, and `bash` tool calls alongside the `exec` or `wait` call that reported them. Pi's stored session file and the messages sent to models remain unchanged.

Because `adapter.ts` registers the shared nested file tracker directly, it works even when the standalone `files-touched` extension is disabled. Tracked file operations cover every mutation recognized by the [shared file collector](../../packages/pi-files-touched/README.md#what-it-tracks), including `apply_patch`, `edit`, `write`, recognized shell edits, and RepoPrompt tools.

Delegated subagent steps launched through `subagent:` frontmatter or `--subagent` run in a separate subagent session and fall outside this view.

## Install

Requires Pi 1.11.0 or later and Node.js 22.19 or later. If `PI_CODING_AGENT_DIR` is set, use that directory in place of `~/.pi/agent` in the paths below.

Prerequisites:

- [Pi Codex Conversion](https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/main/pi/extensions/codex-conversion), installed with `pi install npm:@howaboua/pi-codex-conversion`.
- A local checkout of [Pi Prompt Template Model](https://github.com/w-winter/pi-prompt-template-model) at `~/.pi/agent/extensions/pi-prompt-template-model/` with its dependencies installed. `adapter.ts` imports `~/.pi/agent/extensions/pi-prompt-template-model/index.ts` directly, so if you installed Pi Prompt Template Model via `pi install git:...` under `~/.pi/agent/git/`, clone or symlink it into `~/.pi/agent/extensions/pi-prompt-template-model/`.
- This dot314 checkout as `~/.pi/agent`, or `prompt-template-actions` and `_shared` placed together under `~/.pi/agent/extensions/`.

Add both entries to `~/.pi/agent/settings.json`, then run `/reload`:

```json
{
  "extensions": [
    "-extensions/pi-prompt-template-model/index.ts",
    "extensions/prompt-template-actions/adapter.ts"
  ]
}
```

Because `adapter.ts` loads Pi Prompt Template Model itself, the first entry prevents Pi from auto-discovering it and registering every template command twice. To switch back to loading Pi Prompt Template Model directly, remove both entries and run `/reload`.

## Verifying updates

To check compatibility with your installed versions of Pi Prompt Template Model and Pi Codex Conversion, run `node --test extensions/prompt-template-actions/adapter.test.mjs` from the dot314 repository root. The test runs an offline model in a temporary Pi directory and requires a global npm installation of Pi, the `trash` CLI, and your installed copies of both extensions in `~/.pi/agent`.

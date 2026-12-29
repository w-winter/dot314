# protect-paths

A Pi extension that blocks access to `.git/`, prevents writes to `node_modules/`, blocks Homebrew install and upgrade commands, and asks for confirmation before file deletes or piped shell execution. It complements [Pi Guardrails](https://github.com/aliou/pi-guardrails), which handles `.env` rules, workspace path access, and additional dangerous-command checks. An optional adapter (`codex.ts`) applies both extensions to [Pi Codex Conversion](https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/main/pi/extensions/codex-conversion) tools.

## What it checks

| Target | Behavior |
|---|---|
| `.git/` | Blocks read tools (`read`, `grep`, `find`, `ls`), write tools (`write`, `edit`), and Bash commands that reference `.git/`. |
| `node_modules/` | Blocks `write`, `edit`, mutating Bash commands, and output redirections into `node_modules/`. Read tools and read-only `ls`, `grep`, `rg` without `--pre`, and `find` without mutating actions such as `-delete` or `-exec` remain allowed. |
| Homebrew | Blocks `brew install`, `brew cask install`, `brew bundle`, `brew upgrade`, and `brew reinstall` so the agent uses the project's package manager instead. |
| Deletes | Asks for confirmation before `rm`, `rmdir`, and `unlink`. Literal paths whose parent directories resolve inside `/tmp` run without confirmation, including `$$` process-ID suffixes, while globs, other expansions, `..`, trailing slashes, and symlinks pointing outside `/tmp` still ask. |
| Piped shells | Asks for confirmation before commands that pipe into `sh`, `bash`, `zsh`, `dash`, `ksh`, or `fish`. |

Bash checks parse each command with `just-bash` to inspect nested substitutions, conditionals, and command wrappers such as `sudo`, `env`, and `nohup`. When `just-bash` is unavailable, the extension notifies you once and falls back to regex checks. Parse failures fail closed on protected directory references.

## Install

Requires Pi 1.5.0 or later and Node.js 22.19 or later.

Included in the dot314 Git bundle (see [Install](../../README.md#install) for full-bundle setup). To load only `protect-paths` from the bundle, add this entry to `~/.pi/agent/settings.json` (or replace an existing unfiltered `git:github.com/w-winter/dot314` entry), then run `/reload` or restart Pi:

```json
{
  "packages": [
    {
      "source": "git:github.com/w-winter/dot314",
      "extensions": ["extensions/protect-paths/index.ts"],
      "skills": [],
      "themes": [],
      "prompts": []
    }
  ]
}
```

When this dot314 checkout is your Pi agent directory (`~/.pi/agent`, or `$PI_CODING_AGENT_DIR` when set), Pi discovers `extensions/protect-paths/index.ts` automatically. Run `npm install` at the repository root so `just-bash` is available for AST-backed Bash checks.

## Using with Pi Codex Conversion and Pi Guardrails

The `codex.ts` adapter wraps Protect Paths and a local checkout of [Pi Guardrails](https://github.com/aliou/pi-guardrails) so their `tool_call` policies also govern tools from [Pi Codex Conversion](https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/main/pi/extensions/codex-conversion), including calls made inside `exec` cells:

| Codex tool | Applied checks |
|---|---|
| `exec_command` | Runs the Bash guards, checks any explicit `workdir`, and resolves command paths relative to `workdir` against your workspace boundary. |
| `view_media` | Runs file read checks on the resolved path. |
| `apply_patch` | Parses the patch with Pi Codex Conversion's parser and runs write checks on every affected path, including both paths of a move. One denial blocks the whole patch. |

### Adapter requirements

If `PI_CODING_AGENT_DIR` is set, use that directory in place of `~/.pi/agent` in the paths below.

- Pi 1.11.0 or later and Node.js 22.19 or later.
- Pi Codex Conversion installed from npm via `pi install npm:@howaboua/pi-codex-conversion`. Because `codex.ts` matches the npm package source, git and local checkouts of Pi Codex Conversion are ignored.
- A local checkout of Pi Guardrails at `~/.pi/agent/extensions/pi-guardrails/` with its dependencies installed. `codex.ts` reads `package.json` from that directory at load time, so Pi Guardrails is required and an installation from `pi install npm:@aliou/pi-guardrails` fails to load.
- This dot314 checkout as `~/.pi/agent`, or `protect-paths` and `_shared` placed together under `~/.pi/agent/extensions/` with `just-bash` resolvable from `node_modules`.

Add these entries to `~/.pi/agent/settings.json`, then run `/reload` and check for extension errors:

```json
{
  "extensions": [
    "!extensions/pi-guardrails/**",
    "-extensions/protect-paths/index.ts",
    "extensions/protect-paths/codex.ts"
  ]
}
```

Because `codex.ts` loads both Pi Guardrails and Protect Paths itself, the first two entries prevent Pi from loading either extension twice during auto-discovery. If you load `protect-paths` through a dot314 `packages` entry, exclude `extensions/protect-paths/index.ts` there as well. To restore the standalone guards after a load failure, remove these entries and run `/reload`.

## Security boundary

Shell guards inspect the command string before execution, so a program can still open or modify files that never appear on the command line. Use operating-system isolation when you need a sandbox.

## Verifying updates

`codex.ts` imports internal target-extraction helpers from Pi Guardrails and the internal patch parser from Pi Codex Conversion. After updating either extension, run `node --test extensions/protect-paths/codex.test.mjs` from the dot314 repository root to check compatibility. The test runs an offline model against synthetic policies in a temporary Pi directory and requires a global npm installation of Pi, the `trash` CLI, and your installed copies of Pi Guardrails and Pi Codex Conversion in `~/.pi/agent`.

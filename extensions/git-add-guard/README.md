# git-add-guard

[Pi](https://github.com/earendil-works/pi) extension that routes `git add` and `git stage` through [Stage Guard](../../scripts/stage-guard/). When a coding agent tries to stage a change that fails a check, Pi returns the diagnostics to the agent. The edits stay in the working tree and the request leaves the Git index unchanged.

## Installation

Requires a local dot314 checkout with [Stage Guard installed](../../scripts/stage-guard/#installation). With `guard` set to the absolute path of that checkout, this command loads the extension for one Pi session in the target worktree:

```bash
pi -e "$guard/extensions/git-add-guard"
```

Pi discovers the extension automatically when the dot314 checkout is `~/.pi/agent`. For a separate checkout, an entry in `~/.pi/agent/settings.json` loads the extension each time Pi starts, pointing to the extension in the same checkout as `bin/git`.

```json
{
  "extensions": ["/absolute/path/to/dot314/extensions/git-add-guard"]
}
```

Inside Pi, `!command -v git` prints the path to the checkout's `bin/git`. In a disposable repository, `!git add .` verifies that the guard rejects broad staging requests and asks for explicit paths.

## Command routing

The extension puts the checkout's `bin` directory first on Pi's `PATH` so child tools inherit the wrapper. Git options such as `-C` and `-c` still apply.

For agent shell commands, the extension blocks direct staging calls to `/usr/bin/git` and `/opt/homebrew/bin/git`. Interactive `!` commands from the operator can name either executable directly. The extension routes those staging commands through the wrapper using Pi's `shellPath` and `shellCommandPrefix`. If another extension handles the interactive command first, it controls execution.

Some macOS login shells reorder `PATH` at startup. If `!bash -lc 'command -v git'` or `!zsh -lc 'command -v git'` reports system Git, this snippet at the end of `~/.bash_profile` or `~/.zlogin` restores the wrapper's priority in Pi sessions:

```sh
if [ -n "${PI_STAGE_GUARD_BIN:-}" ]; then
    export PATH="$PI_STAGE_GUARD_BIN:$PATH"
fi
```

## Limits

The extension is a workflow guard for trusted repositories. Commands that construct executable names dynamically, other Git clients, and direct index writes can bypass it. [Stage Guard](../../scripts/stage-guard/) describes the checks, staging restrictions, and local exceptions.

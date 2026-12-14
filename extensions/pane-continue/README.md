# pane-continue

Run `pi -c` or `pi --continue` in an Orca or Rex terminal pane to resume that pane's last saved Pi session. Each pane remembers its own session, including when several panes share a working directory. You can change directories before resuming; Pi opens the saved session in its original working directory.

After a run opens or saves a session, the shell wrapper appends this reminder to Pi's resume command:

```text
Or with `pi -c`
```

## Setup

For a dot314 checkout at `~/dot314/agent` used as Pi's agent directory, add this line to `~/.zshrc` in place of any existing `pi()` wrapper:

```zsh
source "$HOME/dot314/agent/shell/pi.zsh"
```

Source that file in an existing shell to activate the wrapper immediately. New shells load it from `~/.zshrc`. Start a new Pi process or run `/reload` in an existing session to load the extension from `extensions/pane-continue/index.ts`.

The wrapper uses the `pi` executable on `PATH` and sets `PI_CODING_AGENT_DIR` to `~/dot314/agent`. It requires Zsh, `shasum`, and `uuidgen`, which macOS provides.

## Session tracking

The extension identifies panes through Orca's `ORCA_PANE_KEY` environment variable, or in Rex through `REX_BLOCK`, which keeps the same pane ID when Rex restarts. It remembers saved interactive sessions as you start conversations, create sessions, resume, fork, or reload. Background agents and print, JSON, and RPC runs are excluded from tracking. Empty and in-memory sessions leave the last saved record in place.

Records are stored under `~/dot314/agent/cache/pane-continue/`. A pane with no saved session, an invalid record, or a missing session file gets an error when you run `pi -c`. Outside Orca and Rex, `pi -c` uses Pi's directory-based continuation. Rex also resumes a running Pi on its own after the Rex server restarts, so `pi -c` matters there only after you quit Pi yourself. The wrapper also supports `pi -r <session>` for an explicit session and bare `pi -r` for the session-switch picker.

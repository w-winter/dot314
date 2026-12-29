# branch-out

Fork the current Pi session into a split terminal pane or new tab with rotating layout policies, and with optional model and message queuing. Routing, split geometry, and focus behavior are config-driven. Inside Orca, the fork opens as a new pane in the current terminal tab and worktree. The child receives a copy of the parent's whole session tree, including side branches, and opens at the fork point, so `/tree` in the child can switch to any branch.

## Commands

```text
/branch [--tree] [--model <query>] [message]
/branch-tree [--model <query>] [message]
```

`/branch-tree` is the shortcut for `/branch --tree`. In short terminals, the picker reduces the tree viewport while keeping the focused entry visible and a preview row available; when the terminal cannot show both safely, it displays a resize prompt instead of accepting a hidden fork point.

Press `Shift+M` to switch assistant rows between `assistant:` and the model ID recorded for each reply. The picker omits the provider, so a reply from `anthropic/claude-opus-4-6` shows `claude-opus-4-6:`. To change the shortcut, set `keys.toggleModelNames` in `config.json`.

The live preview is shown in the same editor-slot custom UI as `/tool-horizon pick`, retaining the native session-tree title, spacing, and borders. The tree starts in the filter mode set by Pi's `treeFilterMode` setting, as `/tree` does. Pi restores any editor draft when you leave the picker. Markdown and ordinary tool results use Pi's Markdown renderer; Bash commands and `read` results with a recognized path receive syntax highlighting. Hidden thinking blocks are not displayed. `Tab` switches between a larger tree and a larger preview; `Shift+Up`/`Shift+Down` scroll the preview, and `Shift+PageUp`/`Shift+PageDown` page through it. `Enter` forks at the selected entry without navigating the parent; `Esc` clears an active search or closes the picker. Copy actions are omitted.

Selecting a text-only user message forks before it and restores the prompt in the child editor without automatically sending it. Messages with attachments are retained intact, and other selections include history through the chosen entry. The footer describes the selected fork boundary. Very large previews are capped at 7,000 characters or 200 rendered lines with an explicit notice, without truncating the child history. Additional instructions retain the usual auto-submit countdown.

See the [package documentation](../../packages/pi-branch-out/README.md#commands) for examples and preview limits. The history picker requires Pi's interactive terminal UI and Pi `>=0.87.1`.

The model and message arguments are optional and independent.

`/branch` works while the parent is responding or running tools. The child opens on the parent's active path as of the moment you run the command, even if the session file is behind. An unfinished streamed response and later tool results are not included. The parent continues its turn.

- **`--model <query>`** — target model for the child session.  Accepts a fully qualified `provider/model-id` or a fuzzy query scoped to the current provider.  If the query does not resolve safely the child keeps the parent's model.
- **`message`** — prefilled text in the child session's editor with a 10-second auto-submit countdown.  Typing anything or pressing `Esc` cancels the countdown; `Enter` sends immediately.

## Config

Config lives in `extensions/branch-out/config.json` next to the extension.

```json
{
  "launchMode": "split",
  "splitDirection": "counterclockwise,right",
  "preserveFocus": false,
  "keys": {
    "toggleModelNames": "shift+m"
  }
}
```

### `launchMode`

| Value | Behavior |
|-------|----------|
| `"split"` | Open in a new split pane inside the current window (default) |
| `"tab"` | Open in a new tab / surface |

### `splitDirection`

Accepts a single value or a **comma-separated fallback list**.  The first entry supported by the active backend is used; if none match, `right` is the final default.

```json
"splitDirection": "counterclockwise,right"
```

This is useful when `splitDirection` is a rotating policy (unsupported by iTerm2).  The fallback `right` kicks in automatically on that backend.

#### Static directions

| Value | Effect |
|-------|--------|
| `"right"` | Split to the right of the current pane |
| `"down"` | Split below the current pane |
| `"left"` | Split to the left of the current pane |
| `"up"` | Split above the current pane |

#### Rotating layout policies (`cmux`, `tmux` and Rex only)

`clockwise` and `counterclockwise` are stateful layout policies.  On the first `/branch` call the current pane is split in the policy's initial direction.  On each subsequent call the policy picks the next queued managed leaf and splits it in that leaf's assigned direction, building a balanced recursive tree rather than a linear stack.

| Value | Pattern |
|-------|--------|
| `"clockwise"` | First split right → children split up/down → grandchildren split right/left → … |
| `"counterclockwise"` | First split right → children split down/up → grandchildren split left/right → … |

State is persisted per backend and workspace key in `/tmp/pi-branch-out-layout-state.json`.  Stale entries are pruned against live pane/surface lists on each call.  To reset the policy entirely:

```bash
rm /tmp/pi-branch-out-layout-state.json
```

### `preserveFocus`

| Value | Behavior |
|-------|----------|
| `true` | Ask the terminal to keep the source pane selected (default) |
| `false` | Allow the terminal's normal child-focus behavior |

This applies to both `/branch` and `/branch-tree` and is read on every launch. Focus behavior depends on the backend and desktop environment. A successful CLI switch or an active-pane marker does not establish that subsequent keyboard input will reach the child, particularly over a remote connection.

Use the terminal's native pane-switching shortcuts when automatic focus is unreliable. Orca's default bindings are `Cmd+]` / `Cmd+[` on macOS and `Ctrl+]` / `Ctrl+[` on Linux and Windows for the next / previous pane. These follow the desktop client's platform; custom Orca bindings take precedence. Wait for the child Pi editor to start before typing.

## Terminal backend routing

Routing is automatic and tried in this order:

1. `--branch-out-terminal` flag override (always wins)
2. Orca — detected via `ORCA_WORKTREE_ID` and either `ORCA_TERMINAL_HANDLE` or `ORCA_PANE_KEY`
3. cmux — detected via `CMUX_SOCKET_PATH`
4. tmux — detected via `TMUX`
5. Rex — detected via `REX_BLOCK`
6. iTerm2 — detected via `TERM_PROGRAM=iTerm.app`
7. Terminal.app — detected via `TERM_PROGRAM=Apple_Terminal`
8. Ghostty — detected via `GHOSTTY_RESOURCES_DIR` or `TERM_PROGRAM` containing `ghostty`
9. Warp — detected via `TERM_PROGRAM=WarpTerminal`

If no backend is detected, macOS tries iTerm2 and Terminal.app before falling back to an Alacritty window; other platforms fall back to Alacritty. These fallbacks require `launchMode: "tab"`.

The Orca backend opens the fork beside the terminal that ran `/branch` and uses Pi's current working directory. Orca supports `right` (horizontal) and `down` (vertical) splits and requires `launchMode: "split"`.

The Rex backend splits the pane that ran `/branch`, or opens a new tab in the same Rex session, and uses Pi's current working directory. The new pane is a shell that runs the fork, so it stays open after the forked Pi quits. Rotating policies track the panes of each Rex tab.

The Warp backend opens the fork in a new tab in Warp's active window and uses Pi's current working directory. It works with Warp Stable on macOS and Linux when Pi runs on the same machine as Warp, not in an SSH session. It requires `launchMode: "tab"`; for splits inside Warp, run Pi in tmux with `launchMode: "split"`. Each launch writes a temporary [Tab Config](https://docs.warp.dev/terminal/windows/tab-configs/) named `tmp_pi_branch_*.toml`, which the new tab deletes as it starts. If a launch never opens a tab, delete the leftover file from `~/.warp/tab_configs/` on macOS or `${XDG_DATA_HOME:-$HOME/.local/share}/warp-terminal/tab_configs/` on Linux.

### Backend capability matrix

| Backend | `tab` | `split` — static directions | `split` — rotating policies |
|---------|-------|------------------------------|--------------------------|
| Orca | — | `right` `down` | Defaults to `right` |
| cmux | ✓ | `left` `right` `up` `down` | `clockwise` `counterclockwise` |
| tmux | ✓ | `left` `right` `up` `down` | `clockwise` `counterclockwise` |
| Rex | ✓ | `left` `right` `up` `down` | `clockwise` `counterclockwise` |
| iTerm2 | ✓ | `right` `down` | — (use fallback list) |
| Terminal.app | ✓ | — (error) | — (error) |
| Ghostty | — (new window) | — (error) | — (error) |
| Warp | ✓ | — (error) | — (error) |

Backends without a default for the requested `splitDirection` fail fast with an explicit error. Use a comma-separated preference list to select a supported direction across backends (e.g. `"counterclockwise,right"`).

## Examples

```text
/branch
```
Fork current session and open in a new pane/tab using config defaults.

```text
/branch explore the auth edge cases
```
Fork with a queued message.  The child session opens with `"explore the auth edge cases"` prefilled in the editor and a 10-second auto-submit countdown.

```text
/branch --model flash
```
Fork using a fuzzy model query.  If the current provider is Anthropic, `flash` would resolve to the closest Gemini Flash match available; if unresolvable the child keeps the parent's model.

```text
/branch --model gemini/flash-2.5 try rewriting the parser without recursion
```
Fork with both a target model and a queued message.

## Upstream credit

An earlier version of this extension began as an iteration on davidgasquez's [`branch-term.ts`](https://github.com/davidgasquez/dotfiles/blob/main/agents/pi/extensions/branch-term.ts).

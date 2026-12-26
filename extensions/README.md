# Extension reference

This page lists every extension in this repository, plus extensions maintained in their own repositories: three forks and pi-mipmux. [Install](../README.md#install) explains the options in the Install column, and [retired extensions](../RETIRED.md) lists the ones no longer maintained.

● marks an original extension. ◐ links to the upstream project for an adapted extension. See [third-party notices](../THIRD-PARTY-NOTICES.md) for credits.

## Context management

| Extension | Install | Description |
|---|---|---|
| ● [grounded-compaction](grounded-compaction/) | bundle, [npm](https://www.npmjs.com/package/pi-grounded-compaction) | Replaces Pi's compaction and `/tree` branch summaries with model presets, custom prompts, file tracking, earlier user messages for the [summarizer](grounded-compaction/README.md#earlier-user-messages-for-the-summarizer) and [next agent](grounded-compaction/README.md#retaining-user-messages), and optional [required reading](grounded-compaction/README.md#required-reading). |
| ● [model-aware-compaction](model-aware-compaction/) | bundle, [npm](https://www.npmjs.com/package/pi-model-aware-compaction) | Triggers Pi's auto-compaction at per-model percent-used thresholds from `config.json`. Requires `compaction.enabled: true`. |
| ● [session-ask](session-ask/) | bundle, [npm](https://www.npmjs.com/package/pi-session-ask) | `session_intent` returns user messages (with IDs for preceding assistant messages) or the latest compaction summary through any entry in the current, parent, or a specified Pi session, including pre-compaction history. `session_entries` reads entries and surrounding neighbors by ID, runs ranked keyword or literal searches, pages through history, and can summarize tool calls with their status and result IDs. `session_lineage` lists ancestor paths, and `session_ask` delegates broader questions to an isolated analyst with verified citations. From the editor, run `/session-ask <question> [--path <file>] [--scope branch\|compacted\|all]`. |
| [◐](https://github.com/pasky/pi-amplike/blob/main/extensions/handoff.ts "Upstream: pasky/pi-amplike") [handover](handover/) | bundle | `/handover [purpose]` has the current model draft a handoff, opens a linked child session, and pre-fills its editor. The [`prompt.md.example`](handover/prompt.md.example) prompt also works on its own for handoffs to other agents. |
| ● [pi-mipmux](https://github.com/w-winter/mipmux/tree/main/integrations/pi) | [npm](https://www.npmjs.com/package/pi-mipmux) | Settings panel for [mipmux](https://github.com/w-winter/mipmux), an MCP server that selects the files, code maps, and Git patches a task needs and saves them as a context packet. `/mipmux` chooses the folders that packets are built from and sets build preferences such as the budget and the discovery model. The extension applies these settings to the agent's `context_builder` and `context_prepare` calls. Requires mipmux connected to Pi as an MCP server. |
| ● [repoprompt-mcp](repoprompt-mcp/) | bundle, [npm](https://www.npmjs.com/package/pi-repoprompt-mcp) | **Maintenance mode.** The `rp` tool connects Pi to RepoPrompt CE or Classic over MCP. Window and tab bindings follow `/tree` and forks (`/rp bind`, `/rp tab`, `/rp status`). See the [`rp` skill](repoprompt-mcp/README.md#optional-rp-skill). |
| ● [repoprompt-cli](repoprompt-cli/) | manual, [npm](https://www.npmjs.com/package/pi-repoprompt-cli) | **Deprecated.** `rp_bind` and `rp_exec` for RepoPrompt's `rp-cli`, for Pi 0.64.0 and earlier. Use repoprompt-mcp instead. |
| [◐](https://github.com/crstdr/diligent-pi/tree/main/extensions/diligent-context "Upstream: crstdr/diligent-pi") [tool-horizon](tool-horizon/) | bundle | `/tool-horizon` hides tool calls and results before a chosen entry from model context. The conversation and a record of file activity remain, and compaction restores the hidden calls by default. |
| ● [context-limit-fallback](context-limit-fallback/) | manual | Use `/context-limit-fallback` to choose a model with a larger context window for the current session. Pi switches to it at the compaction threshold. Load this extension before [model-aware-compaction](model-aware-compaction/). |
| ● [codex-compaction-coordinator](codex-compaction-coordinator/) | manual | Writes plaintext summaries of history covered by encrypted OpenAI Responses V2 checkpoints when a session switches to another provider. Requires [pi-codex-provider](https://www.npmjs.com/package/@howaboua/pi-codex-provider) and grounded-compaction. |

## Models and providers

| Extension | Install | Description |
|---|---|---|
| ● [assistant-provenance](assistant-provenance/) | bundle, [npm](https://www.npmjs.com/package/pi-assistant-provenance) | Adds a note to the provider request wherever the model changed mid-session, naming the model that wrote the previous reply. The notes aren't saved to the session file. `silentModelGroups` in `config.json` skips switches within a model family. [Demo](../assets/assistant-provenance-demo.gif). |
| [◐](https://github.com/vanillagreencom/kendex/tree/main/pi-extensions/pi-claude-bridge "Upstream: vanillagreencom/kendex") [pi-claude-bridge](pi-claude-bridge/) | bundle | Runs `pi-claude/*` models through the Claude Agent SDK with Pi's full system prompt and tools. If you steer while a tool runs, Claude can see your message before the tool result. On forks and rewinds, the bridge reuses the parts of Claude Code's transcript that match Pi's history. [Differences from Kendex upstream](pi-claude-bridge/README.md#differences-from-kendex-upstream). |
| [◐](https://github.com/zacbemis/pi-antigravity-acp-provider "Upstream: zacbemis/pi-antigravity-acp-provider") [pi-antigravity-acp-provider](https://github.com/w-winter/pi-antigravity-acp-provider) | own repo | Runs Gemini and Claude through `agy acp`, retains native conversation history across Pi forks and branches, and lets Pi control compaction. Apple silicon Macs only. |
| ● [model-sysprompt-appendix](model-sysprompt-appendix/) | bundle, [npm](https://www.npmjs.com/package/pi-model-sysprompt-appendix) | Adds a per-model section to the system prompt, matched on the exact `provider/model` ID or a default. `/model-sysprompt-appendix reload\|status`. |

## Multi-agent

| Extension | Install | Description |
|---|---|---|
| [◐](https://github.com/HazAT/pi-interactive-subagents "Upstream: HazAT/pi-interactive-subagents") [pi-interactive-subagents](https://github.com/w-winter/pi-interactive-subagents) | own repo | Runs subagents in terminal panes, recovers their sessions after a parent restart, and reports when a child is waiting for input. |
| ● [subagent-bridge](subagent-bridge/) | manual | Short handles for children in `subagent_resume` and `intercom`, and an `@parent` alias that children can message. Forwards a child's final reply when the child finishes without reporting back. Requires [pi-interactive-subagents](https://github.com/w-winter/pi-interactive-subagents) and [pi-intercom](https://github.com/nicobailon/pi-intercom). |
| [◐](https://github.com/davidgasquez/dotfiles/blob/e5bfae40d69af8a189f31fbd2648445332856716/agents/pi/extensions/branch-term.ts "Upstream: davidgasquez/dotfiles") [branch-out](branch-out/) | bundle, [npm](https://www.npmjs.com/package/pi-branch-out) | `/branch [--model <query>] [message]` forks the session into a split pane or tab, and `/branch-tree` picks the fork point from the session tree. Supports cmux, tmux, Rex, iTerm2, Terminal.app, Ghostty, Warp, and Orca. |
| [◐](https://github.com/pasky/pi-amplike/blob/main/extensions/btw.ts "Upstream: pasky/pi-amplike") [btw](btw/) | manual | `/btw [--mode <name>] [--model <query>] <prompt>` runs a side question in a child session in the background, with the current context. |

## TUI ergonomics

| Extension | Install | Description |
|---|---|---|
| ● [anycopy](anycopy/) | bundle, [npm](https://www.npmjs.com/package/pi-anycopy) | `/anycopy` opens the session tree with a live preview. `Shift+A` selects nodes, `Shift+R` adds a range, `Shift+C` copies, `Shift+M` shows which model wrote each reply, `Enter` navigates as in `/tree`, and `?` lists all keys. `copyModelNames` in `config.json` labels replies by model when you copy several nodes. [Demo](../assets/anycopy-demo.gif). |
| [◐](https://github.com/damianpdr/pi-thread-switcher "Upstream: damianpdr/pi-thread-switcher") [session-switch](session-switch/) | bundle, [npm](https://www.npmjs.com/package/pi-session-switch) | `/switch-session`, or `pi --switch-session` at startup, opens a session picker with a live preview. [Demo](../assets/switch-session-demo.gif). |
| ● [move-session](move-session/) | bundle, [npm](https://www.npmjs.com/package/pi-move-session) | `/move-session [--family] <path>` moves the session, or its whole family, to another directory and relaunches Pi there. |
| ● [md](md/) | bundle, [npm](https://www.npmjs.com/package/pi-md-export) | `/md` exports the current branch to a Markdown file or the clipboard. `tc` adds tool calls, `t` adds thinking, a number limits the export to the last N turns, and `all` exports the whole session file. `/md tc -bash` excludes a tool and `/md tc +read` keeps only one. `showModelNames` in `config.json` labels replies by model. |
| [◐](https://github.com/MasuRii/pi-tool-display "Upstream: MasuRii/pi-tool-display") [pi-tool-display](https://github.com/w-winter/pi-tool-display) | own repo | Groups tool calls into collapsible summaries, with compact rendering of Code Mode results and file diffs. |
| [◐](https://github.com/tmustier/pi-queue-steer "Upstream: tmustier/pi-queue-steer") [pi-queue-steer](pi-queue-steer/) | bundle | Editable steering and follow-up queues. `/followup <message>` queues work for after the run, `Option+Enter` moves a row between queues, and staged screenshots stay attached. |
| [◐](https://github.com/laulauland/dotfiles/tree/298c674bc3b7b021116252cb455c905f6f91c5b6/shared/.pi/agent/extensions "Upstream: laulauland/dotfiles") [editor-enhancements](editor-enhancements/) | bundle | One editor component with an `@` file picker, shell completions in `!` mode, [raw clipboard paste](https://github.com/tmustier/pi-extensions/tree/main/raw-paste) on `Alt+V`, and slash-command remapping. Disable standalone versions of these components. |
| [◐](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/examples/extensions/interactive-shell.ts "Upstream: earendil-works/pi") [inline-shell](inline-shell.ts) | manual | Expands `!{command}` in prompts before sending, and runs `!command` through your shell with its aliases. See the [zsh example](../shell/pi-inline.zsh.example). Known interactive programs such as `vim`, `less`, and `htop`, and any command run as `!i <command>`, get the terminal until they exit. |
| [◐](https://github.com/earendil-works/pi/blob/16a010fd21c66802cd6702047ee13030a1b1a8a6/.pi/extensions/files.ts "Upstream: earendil-works/pi") [files-touched](files-touched.ts) | bundle, [npm](https://www.npmjs.com/package/pi-files-touched) | `/files-touched` lists files read or changed on the current branch and opens the selected one in VS Code. The [shared collector](../packages/pi-files-touched/README.md#what-it-tracks) also covers shell commands, Codex `apply_patch`, RepoPrompt, and calls nested in pi-codex-conversion's Code Mode. Grounded-compaction, handover, and tool-horizon use it for their file lists. |
| ● [command-center](command-center/) | bundle, [npm](https://www.npmjs.com/package/pi-command-center) | Widget above the editor that lists slash commands from extensions, prompts, and skills. [Demo](../assets/command-center-demo.gif). |
| [◐](https://github.com/tmustier/pi-extensions/tree/main/code-actions "Upstream: tmustier/pi-extensions") [code-actions](code-actions/) | manual | `/code` lets you copy, insert, or run snippets from assistant replies. `run` asks for confirmation and may [execute the snippet in your system shell](code-actions/README.md#actions). |
| ● [computer-use-toggle](computer-use-toggle.ts) | manual | `/computer-use-toggle on\|off` adds or removes [pi-computer-use](https://github.com/injaneity/pi-computer-use) in Pi's settings and reloads. |
| ● [ephemeral-mode](ephemeral-mode.ts) | bundle, [npm](https://www.npmjs.com/package/pi-ephemeral) | `/ephemeral` or `Alt+E` deletes the session file on exit. |
| ● [fork-from-first](fork-from-first.ts) | bundle, [npm](https://www.npmjs.com/package/pi-fork-from-first) | `/fork-from-first` opens a blank session with the current one recorded as its parent, and puts the first user message in the editor. With [pi-rewind-hook](https://github.com/nicobailon/pi-rewind-hook), the fork keeps the current files. |
| ● [pi-codex-apply-patch-display](pi-codex-apply-patch-display/) | manual | Split or unified diffs for pi-codex-conversion's `apply_patch`. Needs [local npm dependencies](pi-codex-apply-patch-display/README.md#requirements). |
| ● [poly-notify](poly-notify/) | manual, [npm](https://www.npmjs.com/package/pi-poly-notify) | Desktop, sound, or Pushover notifications when a long run finishes or waits on a dialog. `/notify` configures it and `Alt+N` toggles it. |
| ● [reverse-thinking](reverse-thinking.ts) | bundle | `Shift+Alt+Tab` cycles thinking levels backwards. |
| [◐](https://github.com/Graffioh/pi-screenshots-picker "Upstream: Graffioh/pi-screenshots-picker") [screenshots-picker](screenshots-picker/) | bundle | Browses and stages screenshots for the next prompt. ``Ctrl+` `` opens the picker and `Ctrl+1` clears the selection. |
| [◐](https://github.com/saadjs/pi/tree/main/extensions/stash "Upstream: saadjs/pi") [stash](stash/) | bundle | A shortcut stashes the editor draft, restores it, or swaps it with the current text. Set the shortcut in `config.json`. |
| [◐](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/examples/extensions/tools.ts "Upstream: earendil-works/pi") [tools](tools/) | bundle | `/tools` enables or disables tools, saved globally and per session branch. |

## Terminal integrations

| Extension | Install | Description |
|---|---|---|
| [◐](https://github.com/HazAT/pi-config/blob/3fb048aa6c8bd1615ed644b3ffc56025f813f96c/extensions/cmux/index.ts "Upstream: HazAT/pi-config") [cmux](cmux/) | manual | Shows agent state in the cmux sidebar and keeps the workspace name in sync with the session name. Branch Out's cmux support works without it. |
| ● [interview-link](interview-link.ts) | manual | Shows a localhost link in the Pi transcript when [pi-interview](https://www.npmjs.com/package/pi-interview) opens a form. Tap the link in Rex on iOS to answer on your phone. |
| ● [iterm-tab-color](iterm-tab-color.ts) | manual | Colors the iTerm2 tab by whether the agent is running. |
| ● [pane-continue](pane-continue/) | manual | `pi -c` in an Orca or Rex pane resumes the session that pane last ran, even when panes share a directory. Requires the [`pi` shell wrapper](../shell/pi.zsh). |
| ● [session-title-sync](session-title-sync/) | manual | Sets the titles of the Pi pane and its tab in Orca or Rex to the session name, at startup and whenever the session is renamed. |

## Guardrails

| Extension | Install | Description |
|---|---|---|
| ● [protect-paths](protect-paths/) | bundle | Blocks `.git/` access, `node_modules/` writes, and Homebrew installs and upgrades. Asks before piped shell execution and deletes, except deletes of literal paths in `/tmp`. Parses Bash commands with just-bash. For `.env` protection, see [pi-guardrails](https://github.com/aliou/pi-guardrails). |
| ● [native-mcp-approvals](native-mcp-approvals/) | bundle, [npm](https://www.npmjs.com/package/pi-native-mcp-approvals) | Asks before each native MCP call that matches the configured tool patterns, including calls from scripts. A missing or invalid [policy file](../packages/pi-native-mcp-approvals/README.md#configuration) blocks native MCP server calls. |

## Skills

| Extension | Install | Description |
|---|---|---|
| ● [skill-templates](skill-templates/) | bundle, [npm](https://www.npmjs.com/package/pi-skill-templates) | Renders `SKILL.template.md` skills with Nunjucks from the invocation's arguments, options, and flags. `{% skill %}` includes other skills. |

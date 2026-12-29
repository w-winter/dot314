# dot314

Extensions, skills, and scripts for the [Pi coding agent](https://github.com/earendil-works/pi).

## Context management

| Extension | Install | Description |
|---|---|---|
| [grounded-compaction](extensions/grounded-compaction/) | bundle, [npm](https://www.npmjs.com/package/pi-grounded-compaction) | Customizes compaction and branch summaries with model presets, custom prompts, file tracking, earlier user-message retention, and optional required reading |
| [model-aware-compaction](extensions/model-aware-compaction/) | bundle, [npm](https://www.npmjs.com/package/pi-model-aware-compaction) | Per-model compaction thresholds, as a percentage of the context window |
| [session-ask](extensions/session-ask/) | bundle, [npm](https://www.npmjs.com/package/pi-session-ask) | Searches and reads the current, parent, or a specified Pi session across compaction boundaries, returning user messages, compaction summaries, exact entries, surrounding context, or compact tool activity. An isolated analyst can investigate broader questions with citations |
| [task-store](extensions/task-store/) | bundle | Stores active and deferred tasks in one local SQLite database, linked to originating sessions, files, and external references. Includes project-scoped agent discovery, per-session prompt pinning, a terminal picker, and a local web editor |
| [handover](extensions/handover/) | bundle | Drafts a handoff, opens a linked child session, and pre-fills its editor with the draft |
| [tool-horizon](extensions/tool-horizon/) | bundle | Hides older tool calls and results from model context while keeping the conversation messages |
| [context-limit-fallback](extensions/context-limit-fallback/) | manual | Defers compaction by switching to a model with a larger context window when you still need earlier messages verbatim |
| [codex-compaction-coordinator](extensions/codex-compaction-coordinator/) | manual | Writes plaintext summaries of history covered by encrypted OpenAI Responses checkpoints, so a session can continue with another provider |

The [full extension reference](extensions/README.md#context-management) also covers integrations with mipmux and RepoPrompt.

## Models and providers

| Extension | Install | Description |
|---|---|---|
| [assistant-provenance](extensions/assistant-provenance/) | bundle, [npm](https://www.npmjs.com/package/pi-assistant-provenance) | Marks mid-session model switches in the provider request, so the current model knows which earlier replies another model wrote |
| [pi-claude-bridge](extensions/pi-claude-bridge/) | bundle | Runs Claude through your Claude Code login with Pi's full system prompt and tools. Supports mid-turn steering and reuse of native Claude transcripts across Pi forks and rewinds |
| [pi-antigravity-acp-provider](https://github.com/w-winter/pi-antigravity-acp-provider) | own repo | Runs Gemini and Claude through `agy acp`, retains native conversation history across Pi forks and branches, and lets Pi control compaction. Apple silicon Macs only |
| [model-sysprompt-appendix](packages/pi-model-sysprompt-appendix/) | bundle, [npm](https://www.npmjs.com/package/pi-model-sysprompt-appendix) | Adds per-model text to the system prompt |
| [pi-model-sort](https://github.com/w-winter/pi-model-sort) | own repo | Sorts the model picker by recent use and restores each model's last thinking level. With the optional Pi Codex extensions, this fork also remembers Persistent mode for `openai-codex/gpt-6.3-astra` |
| [pi-prompt-template-model](https://github.com/w-winter/pi-prompt-template-model) | own repo | Prompt templates set the model, thinking level, and skills for one command. This fork adds [phase presets](https://github.com/w-winter/pi-prompt-template-model#phase-presets) so agents can keep a model and thinking level across turns, then restore your settings. It also supports Persistent mode for `openai-codex/gpt-6.3-astra` and skips plain Pi prompts |

## Multi-agent

| Extension | Install | Description |
|---|---|---|
| [pi-interactive-subagents](https://github.com/w-winter/pi-interactive-subagents) | own repo | Runs subagents in terminal panes, recovers their sessions after a parent restart, and reports when a child is waiting for input |
| [subagent-bridge](extensions/subagent-bridge/) | manual | Short handles for resuming and messaging subagents. Forwards a child's final reply when the child finishes without reporting back |
| [branch-out](extensions/branch-out/) | bundle, [npm](https://www.npmjs.com/package/pi-branch-out) | Forks the session into a new split pane or tab, optionally with another model or a queued message |
| [btw](extensions/btw/) | manual | `/btw` answers a side question in a background session with the current conversation as context |

## TUI ergonomics

| Extension | Install | Description |
|---|---|---|
| [anycopy](extensions/anycopy/) | bundle, [npm](https://www.npmjs.com/package/pi-anycopy) | `/tree` with a live preview and copying of any node, selection, or range |
| [session-switch](packages/pi-session-switch/) | bundle, [npm](https://www.npmjs.com/package/pi-session-switch) | Session picker with a live preview |
| [move-session](extensions/move-session/) | bundle, [npm](https://www.npmjs.com/package/pi-move-session) | `/move-session` moves the session, or its whole family of forks, to another working directory and relaunches Pi there |
| [md](extensions/md/) | bundle, [npm](https://www.npmjs.com/package/pi-md-export) | `/md` exports the current branch, the whole session, or the last N turns to a Markdown file or the clipboard, optionally with tool calls and thinking |
| [pi-tool-display](https://github.com/w-winter/pi-tool-display) | own repo | Groups tool calls into collapsible summaries, with compact rendering of Code Mode results and file diffs |
| [pi-queue-steer](extensions/pi-queue-steer/) | bundle | Editable steering and follow-up queues |
| [editor-enhancements](extensions/editor-enhancements/) | bundle | `@` file picker, shell completions, raw paste, and command remapping, combined in one custom editor |
| [inline-shell](extensions/inline-shell.ts) | manual | Expands `!{command}` in prompts, runs `!command` with your shell's aliases, and gives interactive programs such as `vim` the terminal |
| [files-touched](packages/pi-files-touched/) | bundle, [npm](https://www.npmjs.com/package/pi-files-touched) | Lists files the session read or changed through native, shell, Codex, and RepoPrompt tools |

[Other TUI extensions](extensions/README.md#tui-ergonomics) cover screenshot staging, session management, notifications, and editor shortcuts. See [terminal integrations](extensions/README.md#terminal-integrations) for cmux, Orca, Rex, and iTerm2.

## Guardrails

| Extension | Install | Description |
|---|---|---|
| [git-add-guard](extensions/git-add-guard/) | manual | Runs [Stage Guard](scripts/stage-guard/) on changed lines before staging code. If a check fails, edits remain in the working tree |
| [protect-paths](extensions/protect-paths/) | bundle | Blocks `.git/` access, `node_modules/` writes, and Homebrew installs. Asks before deletes and piped shell commands |
| [native-mcp-approvals](packages/pi-native-mcp-approvals/) | bundle, [npm](https://www.npmjs.com/package/pi-native-mcp-approvals) | Per-call approval for selected MCP tools, including calls from scripts |

## Other extensions I use

[Extensions by other authors](extensions/other-authors.md) lists the Pi extensions by other developers that I use and haven't forked and modified.

## Install

> [!WARNING]
> Version 0.5.16 removes the Sandbox extension. If you rely on its filesystem or network restrictions for shell commands, set up equivalent isolation before updating.

The Git package requires Pi 1.5.0 or later and Node.js 22.19.0 or later:

```bash
pi install git:github.com/w-winter/dot314
pi config   # choose extensions and themes
```

- **bundle**: included in the Git package. To load a subset, [filter the package entry](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/packages.md) in `~/.pi/agent/settings.json`.
- **npm**: also published separately. Install with `pi install npm:<package>`, and don't enable the same extension from the bundle.
- **own repo**: maintained as a fork in a separate repository. Install with `pi install git:github.com/w-winter/<repository>`. If the upstream package is installed, remove it first, because both register the same tools, commands, or provider.
- **manual**: from the root of a dot314 checkout, load a directory with `pi -e ./extensions/context-limit-fallback` or a single file with `pi -e ./extensions/inline-shell.ts`. Include the `.ts` suffix for files. To load it at startup, add the absolute path to the `extensions` array in `~/.pi/agent/settings.json`.

Native MCP Approvals blocks native MCP server calls until you create a valid [policy file](packages/pi-native-mcp-approvals/README.md#configuration). You can disable the extension in `pi config`.

## Skills and scripts

The bundled [skill-templates](extensions/skill-templates/) extension, also on [npm](https://www.npmjs.com/package/pi-skill-templates), renders `SKILL.template.md` skills with Nunjucks when you invoke them, so a skill can take arguments, options, and flags and include other skills.

The skills and scripts below are outside the Git package. To use them, clone this repository, add skill directories to the `skills` array in `~/.pi/agent/settings.json`, and run scripts from the checkout. The [skills list](skills/README.markdown) and [scripts reference](scripts/README.md) describe each one.

- [agy-grounded-compaction](scripts/agy-grounded-compaction/) and [agy-session-ask](scripts/agy-session-ask/): Antigravity CLI hook that runs Pi's grounded compaction without spending Antigravity quota, paired with cited session queries across rewinds and forks
- [prose-review](skills/prose-review/): audit docs, comments, and agent prompts for perspective-taking failures where a model leaks session jargon or omits grounding a cold reader needs
- [session-retrieval](skills/session-retrieval/) and [session-index](scripts/session-index/): incremental SQLite FTS5 search with branch-aware lookup across Pi, Claude Code, Codex, and Antigravity sessions
- [session-view](scripts/session-view/): print a readable transcript from Pi, Claude Code, Codex, Antigravity, or RepoPrompt logs, optionally with tool calls and results
- [rex-pane-message](examples/skills/rex-pane-message/): message an agent in another [Rex](https://www.superlogical.com/rex) pane, such as from Pi to Claude Code, with no receiver setup once its turn settles
- [delegate](skills/delegate/), [plan](skills/plan/), [orchestrate](skills/orchestrate/), and [review](skills/review/): standalone skills for clarifying tasks, critiqued planning, parallel implementation, and independent code review with isolated subagents and quoted parent-session messages
- [build-flow](skills/build-flow/) and [review-flow](skills/review-flow/): `skill-templates` workflows for a full plan-to-review cycle or a review-and-fix pass on an existing patch
- [intercom-resume](skills/intercom-resume/): message a local Pi session absent from [Intercom](https://github.com/nicobailon/pi-intercom) by resuming it in a new Rex tab first
- [gemini-orca](skills/gemini-orca/) and [gemini-rex](skills/gemini-rex/): consult Gemini or delegate coding through an Antigravity CLI tab in Orca or Rex

## License

Released under the [MIT License](LICENSE). [Third-party notices](THIRD-PARTY-NOTICES.md) credit the projects that some extensions are adapted from, with their licenses.

# dot314

Extensions, skills, and themes for the [Pi coding agent](https://github.com/earendil-works/pi).  Several of the extensions are designed to facilitate integration of Pi and [RepoPrompt CE](https://github.com/repoprompt/repoprompt-ce).

This collection is tailored to my workflow and preferences.  I may introduce breaking changes without notice.  While most of the extensions are original or modified, some that were authored by others are republished here unmodified, and those may lag well behind their upstream versions.  Extensions published as [Pi packages](#install-individual-extensions-from-npm) receive my active maintenance.

## Provenance key

| Symbol | Meaning |
|--------|-------------------------|
| ● | original |
| ◐ | forked & modified |
| ○ | republished unmodified |

## Quick start

```bash
pi install git:github.com/w-winter/dot314    # install the package
pi config                                    # enable/disable individual extensions and themes
```

Or try it for a single run without installing:

```bash
pi -e git:github.com/w-winter/dot314
```

## Installation

### Install as a Pi package

**Requires Pi 1.2.0+** (see [packages.md](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/packages.md))

Install from git:

```bash
pi install git:github.com/w-winter/dot314
# (or with the raw URL)
pi install https://github.com/w-winter/dot314
```

Project-local install (writes to `.pi/settings.json`):

```bash
pi install -l git:github.com/w-winter/dot314
```

After installing, use `pi config` to enable or disable individual extensions, skills, and themes. You can also filter in `settings.json`, as in this example:

```json
{
  "packages": [
    {
      "source": "git:github.com/w-winter/dot314",
      "extensions": [
      "./extensions/anycopy/index.ts",
      "./extensions/branch-out/index.ts",
      "./extensions/command-center/index.ts",
      "./extensions/editor-enhancements/index.ts",
      "./extensions/ephemeral-mode.ts",
      "./extensions/files-touched.ts",
      "./extensions/grounded-compaction/index.ts",
      "./extensions/model-aware-compaction/index.ts",
      "./extensions/move-session/index.ts",
      "./extensions/repoprompt-mcp/src/index.ts",
      "./extensions/session-ask/index.ts",
      "./extensions/session-switch/index.ts"
      ]
    }
  ]
}
```

Use `!path` to exclude specific extensions, or list only the ones you want. See [package filtering](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/packages.md#package-filtering) for the full syntax.

Notes:
- `pi install ...` runs `npm install` in the package root automatically
- Some extensions store optional per-user config under `~/.pi/agent/extensions/<extension-name>/...` (e.g. `poly-notify`, `sandbox`, `tools`, `rp-native-tools-lock`).  These files are not part of the package install and are created on-demand or are optional.
- Native MCP approvals require `<agent-dir>/extensions/native-mcp-approvals/config.json`, where the agent directory defaults to `~/.pi/agent`. Missing or invalid configuration blocks native MCP server-tool calls. See the [configuration guide](packages/pi-native-mcp-approvals/README.md#configuration) for the policy format and setup.

### Install individual extensions from npm

Many extensions are also published as standalone npm packages (see the npm column [below](#included-in-the-pi-package)).  They can be installed with:

```bash
pi install npm:<package-name>
```

For example, `pi install npm:pi-repoprompt-mcp`.

See [`packages/`](packages/) for all available npm packages.

---

## Extensions

See [extensions/README.md](extensions/README.md) for more detailed descriptions.

### Included in the Pi package

| | Extension | npm | Description |
|---|---|---|---|
| ● | `anycopy/` | [`pi-anycopy`](https://www.npmjs.com/package/pi-anycopy) | `/tree` with live syntax-highlighted preview + copy |
| ● | `assistant-provenance/` | [`pi-assistant-provenance`](https://www.npmjs.com/package/pi-assistant-provenance) | Gives models awareness of mid-session model switches |
| ◐ | `branch-out/` | [`pi-branch-out`](https://www.npmjs.com/package/pi-branch-out) | Fork session into split pane or new tab with layout policies and optional model/message queuing |
| ● | `command-center/` | [`pi-command-center`](https://www.npmjs.com/package/pi-command-center) | `/command` palette widget |
| ◐ | `editor-enhancements/` | | File picker, shell completions, raw paste, double-esc and slash command remapping |
| ● | `ephemeral-mode.ts` | [`pi-ephemeral`](https://www.npmjs.com/package/pi-ephemeral) | Delete session on exit |
| ◐ | `files-touched.ts` | | Files read/modified widget with path normalization and tracking coverage of Pi-native tools, RepoPrompt, recognized `bash`/`exec_command` shell operations, and `apply_patch` |
| ● | `fork-from-first.ts` | [`pi-fork-from-first`](https://www.npmjs.com/package/pi-fork-from-first) | Quickly fork session from first message to establish parent-child lineage in a blank new session |
| ● | `grounded-compaction/` | [`pi-grounded-compaction`](https://www.npmjs.com/package/pi-grounded-compaction) | Compaction summarizer with model presets, custom prompts, shared files-touched tracking, and cross-provider checkpoint summaries |
| ◐ | `handover/` | | Handover draft with files-touched → fork-from-first → prefill editor |
| ◐ | `image-url-broker/` | | Publishes inline images as stable HTTPS URLs for supported providers |
| ● | `md.ts` | [`pi-md-export`](https://www.npmjs.com/package/pi-md-export) | Export session branch or last N turns to Markdown file or clipboard |
| ● | `model-aware-compaction/` | [`pi-model-aware-compaction`](https://www.npmjs.com/package/pi-model-aware-compaction) | Per-model compaction thresholds |
| ● | `model-sysprompt-appendix/` | [`pi-model-sysprompt-appendix`](https://www.npmjs.com/package/pi-model-sysprompt-appendix) | Per-model system prompt additions |
| ● | [`move-session/`](extensions/move-session/) | [`pi-move-session`](https://www.npmjs.com/package/pi-move-session) | Move the current session to a new working directory; `--family` includes its oldest ancestor and every descendant |
| ● | [`native-mcp-approvals/`](extensions/native-mcp-approvals/) | [`pi-native-mcp-approvals`](https://www.npmjs.com/package/pi-native-mcp-approvals) | Configurable per-call approval for native MCP tools, including scripted calls |
| ◐ | `pi-claude-bridge/` | | Claude Agent SDK bridge for ToS-compliant Claude subscriptions usage in Pi |
| ◐ | `pi-queue-steer/` | | Editable steering and follow-up queues with RepoPrompt-aware interruption events |
| ● | `protect-paths/` | | Blocks `.git/` access and `node_modules/` writes (reads allowed), brew installs, and asks before deletes or piped shells. Pair with [`@aliou/pi-guardrails`](https://github.com/aliou/pi-guardrails) for `.env` protection |
| ● | `repoprompt-mcp/` | [`pi-repoprompt-mcp`](https://www.npmjs.com/package/pi-repoprompt-mcp) | RepoPrompt MCP proxy with adaptive diff rendering, collapsed outputs, read-cache, and branch-safe binding |
| ● | `reverse-thinking.ts` | | Backward thinking-level cycling on `shift+alt+tab` |
| ◐ | `sandbox/` | | OS-level sandboxing |
| ● | `session-ask/` | [`pi-session-ask`](https://www.npmjs.com/package/pi-session-ask) | Query "pre-historical" context (post-compaction, post-fork/handoff) via subagent |
| ◐ | `session-switch/` | | `/resume`-style session picker with live preview, plus `pi --switch-session` startup relaunch |
| ◐ | `screenshots-picker/` | | Screenshot picker with sent-image previews |
| ● | `skill-templates/` | [`pi-skill-templates`](https://www.npmjs.com/package/pi-skill-templates) | Nunjucks-templated `SKILL.template.md` skills rendered from invocation args, options, and flags, and composed from other skills |
| ◐ | `stash/` | | Shortcut-driven editor draft stash, restore, and swap |
| ◐ | `tool-horizon/` | | Hides older tool activity before a chosen session-tree horizon while retaining file provenance |
| ◐ | `tools/` | | UI for enabling/disabling active Pi tools |

### Also included

These extensions are tracked in the repository but not exported by the Pi package.

| | Extension |
|---|---|
| ● | `brave-search/` |
| ◐ | `btw/` |
| ○ | `code-actions/` |
| ◐ | `cmux/` |
| ● | `codex-compaction-coordinator/` |
| ● | `computer-use-toggle.ts` |
| ● | `context-limit-fallback/` |
| ◐ | `extension-stats.ts` |
| ● | `inline-shell.ts` |
| ○ | `interactive-shell.ts` |
| ● | `iterm-tab-color.ts` |
| ● | `pane-continue/` |
| ◐ | `plan-mode.ts` |
| ● | `pi-codex-apply-patch-display/` |
| ● | `poly-notify/` |
| ○ | `preset.ts` |
| ● | `repoprompt-cli/` |
| ● | `roam/` |
| ● | `rp-native-tools-lock/` |
| ● | `session-tab-title/` |
| ● | `subagent-bridge/` |
| ○ | `titlebar-spinner.ts` |
| ○ | `todos.ts` |

### Maintained forks

I maintain these extensions as forks in their own repositories, either because their original authors stopped developing them or because my versions differ from theirs by design. Install them separately from the Pi package, and remove the upstream version first, because both register the same tools, providers or commands.

| | Extension | Description | Install |
|---|---|---|---|
| ◐ | [pi-antigravity-acp-provider](https://github.com/w-winter/pi-antigravity-acp-provider) (upstream: [zacbemis](https://github.com/zacbemis/pi-antigravity-acp-provider)) | Gemini 4 and Claude models from a Google Antigravity plan in Pi, on Apple silicon macOS. Runs on Google's `agy acp` CLI rather than upstream's default standalone ACP server, and adds continuing forks, `/tree` branches and compacted sessions from Antigravity's own conversation records, a context check that lets Pi compact before Antigravity does, Pi tool calls of up to 60 minutes, steering within a running turn, and settings that discourage, deny or remove Antigravity's built-in tools | `pi install git:github.com/w-winter/pi-antigravity-acp-provider` |
| ◐ | [pi-interactive-subagents](https://github.com/w-winter/pi-interactive-subagents) (upstream: [HazAT](https://github.com/HazAT/pi-interactive-subagents)) | Spawn, orchestrate, and manage async subagent sessions in multiplexer panes while the main agent keeps working. Adds Orca and Rex support, conversation profiles, file attachments, recovery of subagent runs after the parent restarts, and reports of child sessions blocked on a dialog | `pi install git:github.com/w-winter/pi-interactive-subagents` |
| ◐ | [pi-tool-display](https://github.com/w-winter/pi-tool-display) (upstream: [MasuRii](https://github.com/MasuRii/pi-tool-display)) | Compact tool call rendering with diff visualization. Adds compact native codemode output, bash commands shown on one row, and an aggregate layout that folds each run's tool calls into one summary | `pi install git:github.com/w-winter/pi-tool-display` |

### Other recommended extensions

These other extensions have also improved my QoL in Pi, so I recommend checking them out.

| Extension | Description | Install |
|---|---|---|
| [bookmark](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/examples/extensions/bookmark.ts) (badlogic) | `/bookmark <label>` to label the last message in the session tree | Copy to `~/.pi/agent/extensions/` |
| [diff](https://github.com/badlogic/pi-mono/blob/main/.pi/extensions/diff.ts) (badlogic) | `/diff` shows git-changed files and opens selected file in VS Code's diff view | Copy to `~/.pi/agent/extensions/` |
| [loop](https://github.com/mitsuhiko/agent-stuff/blob/main/pi-extensions/loop.ts) (mitsuhiko) | `/loop` starts a follow-up loop with a breakout condition | Copy to `~/.pi/agent/extensions/` |
| [pi-codex-conversion](https://github.com/IgorWarzocha/howaboua-pi-stuff/tree/main/packages/pi-codex-conversion) (IgorWarzocha) | Codex-shaped tools for openai-codex models, plus Responses compaction, model verbosity controls, cached transport, and other niceties | `pi install npm:@howaboua/pi-codex-conversion` |
| [pi-codex-goal](https://github.com/fitchmultz/pi-codex-goal) (fitchmultz) | Codex-style `/goal` tracking with model-callable goal tools, token and time accounting, and automatic continuation until the goal is complete | `pi install npm:pi-codex-goal` |
| [pi-computer-use](https://github.com/injaneity/pi-computer-use) (injaneity) | Desktop app observation and interaction tools for macOS, Windows, and Linux | `pi install npm:@injaneity/pi-computer-use` |
| [pi-guardrails](https://github.com/aliou/pi-guardrails) (aliou) | `.env` file protection + AST-based dangerous command gates | `pi install npm:@aliou/pi-guardrails` |
| [pi-intercom](https://github.com/nicobailon/pi-intercom) (nicobailon) | Direct 1:1 messaging between Pi sessions; augments subagents nicely | `pi install npm:pi-intercom` |
| [pi-interview](https://github.com/nicobailon/pi-interview-tool) (nicobailon) | Interactive form-based input gathering with native window support | `pi install npm:pi-interview` |
| [pi-invisible-continue](https://github.com/monotykamary/pi-invisible-continue) (monotykamary) | `/continue` resumes the agent loop without adding prompt text to the LLM context | `pi install npm:pi-invisible-continue` |
| [pi-model-sort](https://github.com/monotykamary/pi-model-sort) (monotykamary) | Sorts model lists by recent usage and restores per-model thinking levels | `pi install npm:pi-model-sort` |
| [pi-nvim](https://github.com/aliou/pi-harness/tree/main/integrations/neovim) (aliou) | Bidirectional Neovim integration: `nvim_context` tool, LSP diagnostics at turn end, file reload after edits, visible-splits injection | Neovim plugin; see [setup instructions](https://github.com/aliou/pi-harness/tree/main/integrations/neovim#installation) |
| [pi-prompt-template-model](https://github.com/nicobailon/pi-prompt-template-model) (nicobailon) | Adds `model`, `skill`, and `thinking` frontmatter to pi prompt templates and chained prompt template execution | `pi install npm:pi-prompt-template-model` |
| [pi-retry](https://github.com/monotykamary/pi-retry) (monotykamary) | Automatically retries most errors with capped backoff and continues after output-token limits | `pi install https://github.com/monotykamary/pi-retry` |
| [pi-rewind-hook](https://github.com/nicobailon/pi-rewind-hook) (nicobailon) | Records exact rewind points for files, allowing restoration during `/tree` navigation and across resumed and forked sessions | `pi install npm:pi-rewind-hook` |
| [pi-rtk-optimizer](https://github.com/MasuRii/pi-rtk-optimizer) (MasuRii) | Rewrites bash commands to their [RTK](https://github.com/rtk-ai/rtk) equivalents and compacts noisy tool output to save tokens | `pi install npm:pi-rtk-optimizer` |
| [pi-token-burden](https://github.com/Whamp/pi-token-burden) (Whamp) | Token usage breakdown and context burden analysis | `pi install npm:pi-token-burden` |
| [pi-web-access](https://github.com/nicobailon/pi-web-access) (nicobailon) | Gemini-powered web search with AI-synthesized overviews and citations | `pi install npm:pi-web-access` |
| [whimsical](https://github.com/mitsuhiko/agent-stuff/blob/main/pi-extensions/whimsical.ts) (mitsuhiko) | Whimsical messages while the agent is working | Copy to `~/.pi/agent/extensions/` |

---

## Themes

| | Theme |
|---|---|
| ● | `violet-dawn.json` |
| ● | `violet-dusk.json` |

## Skills

The Pi package does not export skills.  See [skills/README.markdown](skills/README.markdown) for full descriptions.

| | Skill | Notes |
|---|---|---|
| ● | [`gemini-orca/`](skills/gemini-orca/) | Consult Gemini or delegate coding through Orca and the Antigravity CLI (`agy`) |
| ● | [`gemini-rex/`](skills/gemini-rex/) | Consult Gemini or delegate coding through Rex and the Antigravity CLI (`agy`) |
| ● | `prose-review/` | |
| ● | `rp/` |  |
| ● | `rp-deep-build/` | Requires [pi-codex-goal](https://github.com/fitchmultz/pi-codex-goal) |
| ● | `session-retrieval/` | |

## Scripts

Standalone scripts and hooks (not part of the Pi package). See [scripts/README.md](scripts/README.md) for full descriptions.

| | Script | Description |
|---|---|---|
| ● | [`agy-grounded-compaction/`](scripts/agy-grounded-compaction/) | Antigravity CLI `PreInvocation` hook that runs `grounded-compaction` through `pi` and injects the summary plus deduplicated verbatim user messages after native compaction |
| ● | [`agy-session-ask/`](scripts/agy-session-ask/) | CLI (`lineage` and `ask`) for querying Antigravity CLI transcripts (with stitched parent-fork history) and Pi session files through `pi` |
| ● | [`pi-package-prepack.mjs`](scripts/pi-package-prepack.mjs) | Prepack helper for standalone npm packages under `packages/` that copies extension sources and blocks accidental packaging of local JSON configs |
| ● | [`session-index/`](scripts/session-index/) | Incremental SQLite WAL + FTS5 indexer and BM25 search CLI for Pi, Claude Code, Codex, and Antigravity sessions, attachable read-only from DuckDB |
| ● | [`session-view/`](scripts/session-view/) | Multi-format diagnostic viewer for Pi, Claude Code, Codex, Antigravity, and RepoPrompt session logs (prose-only by default, opt-in tool calls and results) |

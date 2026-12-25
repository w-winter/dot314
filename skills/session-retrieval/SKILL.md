---
disable-model-invocation: true
name: session-retrieval
description: "Search and inspect past local agent sessions (Pi, Claude Code, Codex, Antigravity) using session-index (SQLite FTS5) and session-view."
---

# session-retrieval

Use `session-index` (`~/.pi/agent/scripts/session-index/session-index`, symlinked at `~/.local/bin/session-index`) to locate past local agent sessions across Pi, Claude Code, Codex, and Antigravity (`agy`). Prefer `session-index` over raw `grep`, `find`, or `jq` on session JSONL files, which are dominated by raw tool outputs.

## Core workflow

Follow this three-step workflow:

1. **Discover** candidate sessions with `session-index search` (keyword/phrase/OR) or `session-index list` (recent sessions by project, agent, or date without a keyword).
2. **Inspect** candidate sessions with `session-index context` (pass `--role user` to skim prompts, or `--seq N --branch` to follow `parent_id` lineage and see alternative branch points).
3. **Verify exact details in the source.** Use the hit's `agent` and `source_path` to choose a reader below. The index stores tool metadata and short error excerpts, so a search miss cannot rule out a match in tool output.

## Index storage and freshness

`session-index` maintains a SQLite WAL + FTS5 database at `~/.cache/session-index/sessions.sqlite` (override with `--db`). It indexes prose messages, branch summaries, compaction summaries, and tool call metadata (tool name, compact target, error status, result byte size, bounded error excerpt, and source JSONL line number) from:

- Pi: `$PI_CODING_AGENT_SESSION_DIR` or `~/.pi/agent/sessions`
- Claude Code: `~/.claude/projects` (excluding `/subagents/agent-acompact-*`)
- Codex: `~/.codex/sessions`
- Antigravity (`agy`): `~/.gemini/antigravity-cli/brain` (`transcript_full.jsonl` only)

By default, `session-index search` runs an incremental sync (~1-2s) before querying so recent turns are immediately searchable. Pass `--no-sync` on rapid follow-up searches after the first query.

```bash
session-index stats
session-index sync
```

## Searching and listing sessions

Start with compact discovery (`--files` or default session-grouped output) before reading full turns. When you already know the repo or workspace name, pass `--project <name>` instead of searching for the repo name as a free-text term. Every `search` result includes `source_path`, `session_key`, matching `seq`, and 1-based JSONL `line_no`.

```bash
# Browse recent sessions without a keyword (includes opening user prompt preview)
session-index list --project agent -n 15
session-index list --agent pi --since 2026-12-01 --has-errors --files --no-sync

# Compact discovery (one line per matching session)
session-index search --files 'rp_exec' -n 20

# Exact identifiers and quoted phrases
session-index search 'apply_edits' -n 10
session-index search '"search block not found" -oauth' -n 10

# Structured filters: --role, --agent, --project, --model, --since, --until, --tool, --has-errors
session-index search 'compaction summary' --role user --agent pi --since 2026-11-01 --until 2026-12-31 --no-sync
session-index search 'rebase' --project agent --model opus --has-errors --tool bash --no-sync

# Message-level hits instead of grouping by session
session-index search 'eval rubric' --messages --role user --json --no-sync
```

### Query syntax

- Plain terms are joined with `AND` and Porter-stemmed.
- Identifiers containing underscores, hyphens, dots, or slashes (such as `rp_exec`, `apply_edits`, `git-add-guard`, `src/editor.ts`) are matched as exact adjacent token sequences.
- Quoted strings (`"search block not found"`) match exact phrases.
- Prefix wildcards (`reb*`), exclusions (`-oauth`, `-"test data"`), and parenthesized `OR` groups are supported.
- Pass `--raw-fts` to send raw SQLite FTS5 `MATCH` syntax directly.

### Fuzzy or conceptual searches

When the user remembers the topic rather than exact wording, do not run a long natural-language sentence as an `AND` query. Expand the concept into 1 to 3 targeted queries using parenthesized `OR` groups plus date, project, or `--role user` filters, passing `--no-sync` after the first query:

```bash
session-index search '("git add" OR staging) (lint OR guard)' --files -n 10
session-index search '(eval OR benchmark OR rubric) (prompt OR model)' --role user --no-sync -n 10
session-index search '("changed direction" OR "different approach" OR pivot) (plan OR design)' --project agent --no-sync -n 10
```

If 2 to 3 targeted queries do not surface the right session, stop iterating and ask the user for a timeframe, agent, project, or remembered phrase.

## Inspecting matches with `session-index context`

Read the matching turn and surrounding conversation directly from the index before escalating to raw JSONL. Empty tool-only assistant turns are omitted by default; pass `--include-empty` to display them. Pass `--max-chars N` when skimming many turns to collapse injected `<skill>` and `<file>` XML blocks and bound each message to `N` characters.

```bash
# Skim user prompts in a candidate session without skill/file block bloat
session-index context "<session_key_or_id>" --role user --max-chars 240 -n 30

# Surrounding messages around a hit
session-index context "<session_key_or_id>" --seq 42 --window 5

# Follow parent_id lineage in a branched Pi or Claude session (also lists alternative branch points)
session-index context "<session_key_or_id>" --seq 42 --branch

# Machine-readable JSON output
session-index context "<session_key_or_id>" --seq 42 --branch --json
```

Each stored message links to its nearest stored ancestor via `parent_id`, skipping non-message JSONL entries. Non-leaf branches are structurally meaningful (for example, returning to a clean seed context after finishing a subtask) and do not imply failure. When a `session_id` matches multiple files (such as Claude Code subagents sharing a parent ID), pass `session_key` or `source_path` instead.

## Raw trace inspection with `session-view`

`session-view` is at `~/.pi/agent/scripts/session-view/session-view` (symlinked at `~/.local/bin/session-view`). Use it when `session-index` points you at a `source_path` and you need exact tool-call arguments or tool outputs, or when inspecting RepoPrompt `AgentSession-*.json` files directly.

```bash
# Default: prose-only
session-view /absolute/path/to/session.jsonl

# Include assistant tool invocations with full arguments
session-view --include-tool-calls /absolute/path/to/session.jsonl

# Include bounded tool outputs when outputs are evidence
session-view --include-tool-calls --include-tool-results /absolute/path/to/session.jsonl

# Resolve by UUID prefix or latest local session
session-view 02b7fec0
session-view --path --latest pi
session-view --latest claude
session-view --latest codex
session-view --latest agy
session-view --latest rp
```

For a targeted question, choose the reader by the session format, regardless of which model answered:

- Pi (`pi`): Pass `source_path` as `sessionPath`. To read one match, pass its `entry_id` as `entryId` to `session_entries`. For surrounding context, use `fromEntryId` instead. Use `session_ask` to investigate a question across messages. Both tools default to the selected branch, or the last recorded branch for a saved file. Only use `scope: "all"` if the user requests other branches.
- Antigravity CLI (`agy`): Run `node ~/.pi/agent/scripts/agy-session-ask/cli.ts ask --path "<source_path>" "<question>"` to query the active conversation and its ancestors.
- Claude Code (`claude`) and Codex CLI (`codex`): Use `session-view` on `source_path`. For tool evidence, add `--include-tool-calls --include-tool-results`.

Use `seq` with `session-index context` and `line_no` to locate the record in the original file. Neither is a Pi entry ID. `--branch` follows the most recently recorded child at each fork after the selected message. Verify which branch applies and check later corrections before reporting a decision.

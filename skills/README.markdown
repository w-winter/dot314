# Skills

- ● [`gemini-orca/`](gemini-orca/)
  - Consult Gemini on plans, reviews, investigations, or rephrasing, or delegate coding in an interactive Antigravity CLI (`agy`) tab in Orca. Files under `prompt-exports/` hold long prompts and results. The skill covers waiting for completion and resuming conversations by ID. Invoke with `/skill:gemini-orca`.
  - **Requires:** Orca, an authenticated Antigravity CLI (`agy`), `jq`, and `AGY_CLI_AUTO_COMPACT_OVERRIDE` set to the desired compaction threshold in Gemini tokens.
- ● [`gemini-rex/`](gemini-rex/)
  - The same workflow as `gemini-orca`, in an `agy` tab of the current Rex session. Rex reports when each Gemini turn ends, so the skill waits on that instead of reading the screen. Invoke with `/skill:gemini-rex`.
  - **Requires:** Rex, the `rex-pane-message` skill's helpers in `~/.agents/skills/rex-pane-message/`, an authenticated Antigravity CLI (`agy`), `jq`, and `AGY_CLI_AUTO_COMPACT_OVERRIDE` set to the desired compaction threshold in Gemini tokens.

- ● [`prose-review/`](prose-review/)
  - Post-hoc review of docs, comments, and prompts (user-facing or agent-facing) for the curse-of-knowledge failure mode: models write as if the reader shares their context window, leaking local jargon, plan/changelog language, and orphaned deixis, while omitting definitions and grounding a cold reader needs. Names the intended reader per file, then fixes leakage and omission directly.

- ● [`session-retrieval/`](session-retrieval/)
  - Search and inspect past local agent sessions (Pi, Claude Code, Codex, Antigravity) through [`scripts/session-index/`](../scripts/session-index/) (SQLite WAL + FTS5 BM25 search and branch-aware context lookup) and [`scripts/session-view/`](../scripts/session-view/) (raw tool-call and tool-result recovery).

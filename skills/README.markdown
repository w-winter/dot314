# Skills

- ● [`gemini-orca/`](gemini-orca/)
  - Consult Gemini on plans, reviews, investigations, or rephrasing, or delegate coding in an interactive Antigravity CLI (`agy`) tab in Orca. Files under `prompt-exports/` hold long prompts and results. The skill covers waiting for completion and resuming conversations by ID. Invoke with `/skill:gemini-orca`.
  - **Requires:** Orca, an authenticated Antigravity CLI (`agy`), `jq`, and `AGY_CLI_AUTO_COMPACT_OVERRIDE` set to the desired compaction threshold in Gemini tokens.
- ● [`gemini-rex/`](gemini-rex/)
  - The same workflow as `gemini-orca`, in an `agy` tab of the current Rex session. Rex reports when each Gemini turn ends, so the skill waits on that instead of reading the screen. Invoke with `/skill:gemini-rex`.
  - **Requires:** Rex, the `rex-pane-message` skill's helpers in `~/.agents/skills/rex-pane-message/`, an authenticated Antigravity CLI (`agy`), `jq`, and `AGY_CLI_AUTO_COMPACT_OVERRIDE` set to the desired compaction threshold in Gemini tokens.

- ● [`rp/`](rp/)
  - Guidance for agents that work in [RepoPrompt](https://repoprompt.com/docs) through the `rp` tool. Once the skill is loaded, the agent uses `rp` instead of shell or built-in file tools to read, search and edit repository files. It covers binding to the right RepoPrompt window and tab, checking that the target repository is one of the workspace's root folders before touching it, keeping unrelated repositories in separate workspaces, picking the RepoPrompt tool for each task, running independent read-only calls in parallel, and using RepoPrompt's Agent Mode, Context Builder and Oracle.
  - **Requires:** the RepoPrompt macOS app and the [`repoprompt-mcp`](../extensions/repoprompt-mcp/) extension, which provides the `rp` tool

- ● [`rp-deep-build/`](rp-deep-build/)
  - Goal-driven full build loop: plan (with or without multi-agent critique) → approve → implement (direct or orchestrated) → validate → review → fix until Ship. Rendered from `SKILL.template.md` with configurable planner (`deep`|`build`) and executor (`auto`|`direct`|`orchestrate`).
  - Composes RepoPrompt-managed skills: [`rp-build`](https://github.com/repoprompt/repoprompt-ce/blob/main/Sources/RepoPrompt/Infrastructure/AI/Prompts/Workflows/WorkflowPrompt%2BBuild.swift), [`rp-deep-plan`](https://github.com/repoprompt/repoprompt-ce/blob/main/Sources/RepoPrompt/Infrastructure/AI/Prompts/Workflows/WorkflowPrompt%2BDeepPlan.swift), [`rp-review`](https://github.com/repoprompt/repoprompt-ce/blob/main/Sources/RepoPrompt/Infrastructure/AI/Prompts/Workflows/WorkflowPrompt%2BReview.swift), [`rp-orchestrate`](https://github.com/repoprompt/repoprompt-ce/blob/main/Sources/RepoPrompt/Infrastructure/AI/Prompts/Workflows/WorkflowPrompt%2BOrchestrate.swift)
  - **Requires:** [`pi-codex-goal`](https://github.com/fitchmultz/pi-codex-goal) for durable `create_goal`/`update_goal` tools, and [`skill-templates`](../extensions/skill-templates/) for `SKILL.template.md` rendering

- ● [`prose-review/`](prose-review/)
  - Post-hoc review of docs, comments, and prompts (user-facing or agent-facing) for the curse-of-knowledge failure mode: models write as if the reader shares their context window, leaking local jargon, plan/changelog language, and orphaned deixis, while omitting definitions and grounding a cold reader needs. Names the intended reader per file, then fixes leakage and omission directly.

- ● [`session-retrieval/`](session-retrieval/)
  - Search and inspect past local agent sessions (Pi, Claude Code, Codex, Antigravity) through [`scripts/session-index/`](../scripts/session-index/) (SQLite WAL + FTS5 BM25 search and branch-aware context lookup) and [`scripts/session-view/`](../scripts/session-view/) (raw tool-call and tool-result recovery).

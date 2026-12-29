# Skills

See [Skills and scripts](../README.md#skills-and-scripts) for how to enable these skills in Pi.

- ● [`build-flow/`](build-flow/)
  - Combines `delegate`, `plan`, `orchestrate`, and `review` into one workflow that plans a change, asks for approval of the plan and execution route, implements and validates the changes, and coordinates independent reviews and fix verification. Invoke with `/skill:build-flow [options] -- <task>`. See [`SKILL.template.md`](build-flow/SKILL.template.md) for the workflow options.

- ● [`delegate/`](delegate/)
  - Establishes writable versus read-only workspace roots, sharpens the task against repository evidence, records user intent and approvals with message IDs, and briefs tool-capable subagents such as an [`explorer`](../examples/agents/explorer.md). Also provides the shared delegation protocol used by `plan`, `orchestrate`, `review`, `build-flow`, and `review-flow`. Invoke with `/skill:delegate`.

- ● [`gemini-orca/`](gemini-orca/)
  - Consult Gemini on plans, reviews, investigations, or rephrasing, or delegate coding in an interactive Antigravity CLI (`agy`) tab in Orca. Files under `prompt-exports/` hold long prompts and results. The skill covers waiting for completion and resuming conversations by ID. Invoke with `/skill:gemini-orca`.
  - **Requires:** Orca, an authenticated Antigravity CLI (`agy`), `jq`, and `AGY_CLI_AUTO_COMPACT_OVERRIDE` set to the desired compaction threshold in Gemini tokens.
- ● [`gemini-rex/`](gemini-rex/)
  - The same workflow as `gemini-orca`, in an `agy` tab of the current Rex session. Rex reports when each Gemini turn ends, so the skill waits on that instead of reading the screen. Invoke with `/skill:gemini-rex`.
  - **Requires:** [Rex](https://www.superlogical.com/rex), the [`rex-pane-message`](../examples/skills/rex-pane-message/) skill's helpers in `~/.agents/skills/rex-pane-message/`, an authenticated Antigravity CLI (`agy`), `jq`, and `AGY_CLI_AUTO_COMPACT_OVERRIDE` set to the desired compaction threshold in Gemini tokens.

- ● [`intercom-resume/`](intercom-resume/)
  - Message a local Pi session missing from Intercom. If the session has closed, the skill resumes it in a new Rex tab before sending the message through Intercom.
  - **Requires:** [pi-intercom](https://github.com/nicobailon/pi-intercom), [Rex](https://www.superlogical.com/rex), `jq`, and the [`rex-pane-message`](../examples/skills/rex-pane-message/) helpers.

- ● [`orchestrate/`](orchestrate/)
  - Divides an approved plan by file ownership and dependencies, assigns cohesive work items to [`implementer`](../examples/agents/implementer.md) subagents, verifies each completion report against the actual changes, and checks the integrated diff. Invoke with `/skill:orchestrate`.

- ● [`plan/`](plan/)
  - Investigates a change with optional [`explorer`](../examples/agents/explorer.md) subagents, resolves open product or scope choices with you, drafts an implementation plan following the active [`planner`](../examples/agents/planner.md) definition, and sends it to an independent [`plan-critic`](../examples/agents/plan-critic.md) before finalizing. Invoke with `/skill:plan`.

- ● [`prose-review/`](prose-review/)
  - Post-hoc review of docs, comments, and prompts (user-facing or agent-facing) for perspective-taking failure modes where models write as if the reader shares their context window, leaking local jargon, plan/changelog language, and orphaned deixis, while omitting definitions and grounding a cold reader needs. Names the intended reader per file, then fixes leakage and omission directly.

- ● [`review/`](review/)
  - Reviews an exact Git comparison with an independent [`patch-reviewer`](../examples/agents/patch-reviewer.md). Standalone `/skill:review` is report-only by default and adds a parallel [`maintainability-reviewer`](../examples/agents/maintainability-reviewer.md) on request. `build-flow` and `review-flow` run both reviewers in parallel unless you pass `--skip-maintainability`. When you authorize corrections, the coordinator verifies maintainability edits itself and resumes `patch-reviewer` to check correctness fixes and behavior-affecting changes.

- ● [`review-flow/`](review-flow/)
  - Runs the review stage of `build-flow` on an existing change. It starts with fresh reviewers unless you ask to continue an earlier review. The coordinator applies and verifies fixes within the scope of your request and approved decisions. Invoke with `/skill:review-flow [--skip-maintainability] -- <task>`.

- ● [`rex-pane-message/`](../examples/skills/rex-pane-message/)
  - Send a message to an agent in another Rex pane, for example from Pi to Claude Code. The helpers list panes by name, wait for its turn to finish, and send the message as a single paste.
  - **Requires:** [Rex](https://www.superlogical.com/rex) and `jq`. Copy the whole directory to `~/.agents/skills/rex-pane-message/` so Pi and other agents can share the same skill and helpers.

- ● [`session-retrieval/`](session-retrieval/)
  - Search and inspect past local agent sessions (Pi, Claude Code, Codex, Antigravity) through [`scripts/session-index/`](../scripts/session-index/) (SQLite WAL + FTS5 BM25 search and branch-aware context lookup) and [`scripts/session-view/`](../scripts/session-view/) (raw tool-call and tool-result recovery).

## Planning, implementation, and review

`delegate`, `plan`, `orchestrate`, `review`, `build-flow`, and `review-flow` work together with [Pi Interactive Subagents](https://github.com/w-winter/pi-interactive-subagents), [Session Ask](../extensions/session-ask/), [Skill Templates](../extensions/skill-templates/), and [Interview](https://www.npmjs.com/package/pi-interview).

For the full workflow, copy `explorer.md`, `planner.md`, `plan-critic.md`, `implementer.md`, `patch-reviewer.md`, and `maintainability-reviewer.md` from [examples/agents/](../examples/agents/) into your project's `.pi/agents/` or your global `~/.pi/agent/agents/`. If you already have roles with those names, check that they use `session-mode: lineage-only` and have access to repository tools.

The [Codex session investigator](../examples/agents/codex-session-investigator.md) and [Session Ask analyst](../examples/agents/session-ask-analyst.md) are optional prompts for transcript queries.

Run `delegate`, `plan`, `orchestrate`, or `review` on its own, or use `build-flow` to combine them with Skill Templates. Put `--` between any options and the task text, even when you pass no options.

```text
/skill:build-flow -- Make billing webhooks idempotent
/skill:build-flow --planner delegate --executor orchestrate -- Make billing webhooks idempotent
```

By default, your main session drafts the plan while following the active `planner` prompt. The second example delegates both planning and implementation. Both pause with Interview so you can confirm the plan and execution route before editing code.

To review and correct a change you've already made, use `review-flow`, which starts at the review stage:

```text
/skill:review-flow -- Review the uncommitted billing webhook changes
```

To use a different model or thinking level when your main session drafts the plan, configure a `planning` preset in [pi-prompt-template-model](https://github.com/w-winter/pi-prompt-template-model#phase-presets). `plan` restores your settings before returning the plan. `build-flow` keeps the preset through approval, then restores your settings before implementation.

The six skills share `delegate`'s rules for scoping and briefing work. Pi Interactive Subagents launches the example roles in `lineage-only` sessions. Each child starts with a link to the parent session and inspects the repository directly. Sharing selected messages instead of the full transcript reduces the risk that the coordinator's earlier conclusions will bias critics and reviewers. When a blocking ambiguity stops a child mid-turn, the child can send a question to the coordinator through `caller_ping`.

Pi Interactive Subagents delivers each child's final reply to the coordinator. The coordinator saves the implementation plan in the project and can retrieve earlier replies through Session Ask.

The coordinator uses `parentEntryIds` on `subagent` and `subagent_resume` to quote selected messages from the active branch. If you replied "only the second option," the child receives both the proposal and your reply. For other branches or sessions, the coordinator quotes the relevant passages and cites each message by ID, session path, and branch cutoff.

Children can use Session Ask to check for omitted decisions or later corrections. `session_lineage` identifies the parent session, `session_intent` locates your messages, and `session_entries` retrieves the original exchanges, including those from before compaction. When the coordinator resumes a child with a correction, the new cutoff lets the child read the parent conversation through that handoff.

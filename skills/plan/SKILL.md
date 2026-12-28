---
name: plan
description: Investigate a change, resolve material choices with the user, and produce an independently critiqued implementation plan.
disable-model-invocation: true
---

# Planning

Apply `../delegate/SKILL.md` (included in `build-flow`). This workflow is planning-only, so leave product source unchanged and stop before implementation.

## Choose the planner

Use the planner setting from `build-flow`. Standalone planning defaults to `self` unless the user asks for delegation.

Use the active Pi Interactive Subagents definition for the chosen role. Match its `name` in `.pi/agents/` under the current working directory or in `$PI_CODING_AGENT_DIR/agents/` (normally `~/.pi/agent/agents/`). Project definitions take precedence. If you cannot read the required definition, report the blocker and stop.

- **Self.** Before investigating, read the active `planner` definition (normally `planner.md`) in full. Follow its entire prompt body for the draft, including the engineering standards and output format. Where it refers to a parent session, use this session's original messages and decisions. Keep your own tools and ignore the role's `model` and `thinking` fields. Ask the user before switching to delegated planning.
- **Delegate.** Use `planner` unless the user specifies a variant. Check availability with `subagents_list`. Read the definition to confirm repository tools and `session-mode: lineage-only`. If the role is unavailable or lacks either requirement, report the blocker and stop.

### Planning preset (self only)

If `planning` is an allowed name for `activate_preset` and `restore_preset` is available, call `activate_preset({ name: "planning" })` once before investigating. Otherwise keep your current settings. Call each preset tool on its own and wait for confirmation before continuing. If a change fails, report the error and stop.

Keep the preset through questions, critique, and revisions, even when you end a turn to wait for replies. If the user changes the model or thinking level manually, keep their choice and don't reactivate the preset.

Call `restore_preset({})` only for a preset you activated for this task. Outside `build-flow`, restore your settings before returning the plan. In `build-flow`, keep the preset until the user approves both the plan and the execution route. Restore on early exit in either workflow.

## Understand the change

Investigate enough to explain the current behavior, the requested change, and the governing constraints. Dispatch focused `explorer` subagents when independent questions span large subsystems, multiple repositories, Git history, or external documentation. Keep the user's objective separate from your interpretation of how to meet it.

Ask about choices that materially change the outcome, cost, scope, or risk when evidence cannot settle them. Present concrete alternatives, consequences, and your recommendation. Use chat for a single simple question and `interview` for related decisions. Ask dependent questions only after their prerequisites are settled.

Honor any involvement preference the user states (up front after reconnaissance, mid-flow against a concrete draft, or hands-off except for blockers). Otherwise ask questions only when genuine product, scope, or policy choices remain unresolved.

## Draft the plan

If delegating, ask the planner to use its own format and return the full draft in its final reply. Read the draft in full.

In either mode, **you own the final document**. Verify the draft against the original request and source, then write one authoritative plan at the project's usual location, such as `docs/plans/<topic>-<date>.md`. Preserve the draft's justified details and verification steps as you organize the final plan into four sections:

- **Intent and decisions.** Quote the user's task-defining words verbatim. Include relevant context and cite the original decisions by entry ID. State exclusions and writable versus read-only roots. Append later corrections and mark which earlier decisions they supersede.
- **Problem and evidence.** Explain the refined problem, relevant current behavior, verified constraints, assumptions behind any derived rules (including what would disprove each rule), and unresolved choices.
- **Design.** Specify the smallest sufficient solution, affected files, reuse of existing mechanisms, contracts, trade-offs, and relevant failure or lifecycle behavior. Justify every new module, config, flag, threshold, or file against a user requirement or verified code constraint. Isolate any required scope expansion for explicit approval.
- **Execution and verification.** Order the work by dependency. For each item, state its objective, touched files, completion condition, and the check that demonstrates it. For bugs, start with a failing reproduction.

## Challenge and finish

Unless `build-flow` skips critique, send the assembled plan and original decision sources to a fresh `plan-critic` with `interactive: false`. Ask where the plan misstates the request, adds unnecessary work, or fails against the source. For a delegated draft, ask the critic to flag implementation details dropped without supporting evidence. Give it the planner's session path and identify the relevant round if the planner has since replied again.

Read the critic's full reply. Verify each issue against source and intent, correct the plan, and briefly explain any rejected findings. Resolve material open choices with the user and record their answers.

Check the finished plan against the original messages and governing documents in addition to your intent section. Confirm that a fresh implementer can tell what to change, what to leave alone, and how to verify the work. Return the plan path, proposed implementation boundary, critique outcome, and any unresolved decisions. Report the plan as incomplete if a required critique is missing or a blocking decision remains. Standalone planning ends here.

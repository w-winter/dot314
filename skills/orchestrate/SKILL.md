---
name: orchestrate
description: Assign an approved implementation plan to Pi workers and verify their combined changes.
disable-model-invocation: true
---

# Orchestrate

Apply `../delegate/SKILL.md` (included in `build-flow`). The coordinator owns integration and verification, while `implementer` workers own their assigned edits.

Read the approved plan in its existing format, and recover the original request and decisions separately if the plan omits them. If a draft only needs approval, ask for approval rather than rewriting the plan. If no plan exists, follow `../plan/SKILL.md` first. Confirm approval of both the plan and delegated execution before dispatch (inside `build-flow`, rely on the approval already obtained).

## Divide by ownership

Group work by dependencies and shared decisions. Map every requirement and acceptance check to a single owner. Give one `implementer` a cohesive change rather than splitting tightly coupled edits. Run independent groups in parallel only when their file ownership is disjoint and neither depends on an unsettled decision from the other.

Give each worker (`interactive: false`, fresh `lineage-only` session) the plan path, verbatim original intent and entry IDs, assigned outcome, owned files, prerequisites, verified findings about the affected code, and checks to run. Name sibling responsibilities, require workers to report conflicts instead of editing across boundaries, and reserve staging and commits for the coordinator.

## Verify and integrate

Before starting dependent work, read each worker's full reply and verify its claims against the actual changes and checks. Resume the responsible worker via `subagent_resume` for bounded corrections, passing any late user steering explicitly. Stop on unresolved dependencies or any required change to the approved scope.

Inspect the integrated diff and run checks that exercise the groups together. Account for each approved item with changed files and verification evidence. Include each worker's results and session path, unresolved conflicts, and blockers in your reply. Inside `build-flow`, return control to the coordinator for validation and review. When running standalone, stage only intended work as permitted by the repository and user.

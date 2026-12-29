---
name: review
description: Review an exact Git comparison with independent Pi reviewers, adjudicate findings, and verify corrections with the original code reviewer.
disable-model-invocation: true
---

# Review

Apply `../delegate/SKILL.md` (included in `build-flow` and `review-flow`). Standalone review is report-only unless the user authorizes corrections. Inside `build-flow`, apply verified corrections within the approved plan and route. Inside `review-flow`, apply them within the boundary that workflow establishes.

## Establish the scope

For each reviewed root, confirm the worktree and exact Git comparison. Resolve commits and inspect the changed-file inventory, including deletions. Distinguish staged content from the working tree, and include untracked files for all-uncommitted reviews. Separate unrelated changes and reference material from the requested patch. Ask if the baseline or scope is ambiguous.

Give reviewers absolute paths to governing documents, the exact comparison, relevant external evidence, and validation results with their limits. Ask them to inspect the diff and source directly and check the patch against the original request. If the user approved a plan, ask reviewers to check the patch against it and challenge its technical assumptions.

Require reviewers to report the conformance review blocked rather than substituting a generic pass if a named plan or specification cannot be read, and to state what they could verify and what remains open for any other missing evidence. Do not treat partial findings as a clean verdict.

## Review independently

Launch `patch-reviewer` for correctness and security. Launch `maintainability-reviewer` **in parallel** when the `build-flow` or `review-flow` setting enables it or the user requests it in a standalone review. Use fresh `lineage-only` sessions with `interactive: false` for autonomous runs. Give both the same comparison. Require each reviewer to apply its full profile rubric, leave the patch untouched, and return the complete review in its final reply. Keep the initial reviews independent by withholding each reviewer's findings from the other.

Keep the patch unchanged until every requested review finishes and you have read each reply in full. If the patch changes during the initial review, have affected reviewers cover the changes before closing that pass.

For each follow-up, use `subagent_resume` with the original reviewer's session. Include the relevant prior findings and their resolutions. Make sure the reviewer receives the current parent cutoff even when there are no new user instructions.

## Recover incomplete reviews

Never drop a requested reviewer or treat an incomplete review as clean.

- If the user cancels, stop the cancelled work. Only restart it at the user's request.
- A `stalled` notification means Pi has lost reliable activity updates. The reviewer may still be working. Check the notification and available session output. If its state remains uncertain, report the blocker and avoid a duplicate launch.
- For an interruption unrelated to cancellation, confirm the session has stopped and use `subagent_resume` if the assignment still applies.
- For a failed launch, execution error, or incomplete reply, identify the cause and confirm that no attempt is running. Retry only when you have a concrete reason to expect success. Otherwise report the missing review as blocked.

## Adjudicate and verify

Keep a ledger in the conversation. Merge overlapping findings under stable IDs. For each issue, record which reviewers raised it, the evidence, your disposition, and any correction or verification. Check both the reported problem and the proposed remedy against current source, the original request, and the approved boundary.

- Investigate missing facts. Reject disproven claims with verified evidence. Record optional and pre-existing issues without implementing them.
- Flag any verified scope or plan conflict, substantiated `Major Rethink`, or material choice only the user can settle, explaining what would have to change.

If a reviewer raised blockers and you would reject all of them, give that reviewer one chance to challenge your reasoning. This applies in report-only mode and even when you accept fixes from the other reviewer. If the same reviewer will verify corrections, include the challenge in that request. Otherwise resolve it before editing or reporting.

Send the disputed finding IDs and the evidence against each. Ask for a counterexample or any other blocker already identified, without reopening the full review. Check the reply against source and record the outcome. Close disproven findings without requiring a revised verdict.

For a report-only review, report the outcome below and stop. When you have authorization to fix findings, pause edits and ask the user first whenever a user decision blocks progress.

## Verify corrections

Fix verified in-scope blockers and required maintainability issues directly or through the responsible `implementer`. If the reviewed patch is staged, record its tree with `git write-tree` before editing or unstaging so follow-up reviewers can diff against the last reviewed snapshot. Reproduce bugs before fixing them and establish behavior checks before restructuring. Rerun affected validation and inspect the combined diff.

Verify maintainability fixes yourself. Give `maintainability-reviewer` one substantive pass and never resume it to verify edits.

Resume `patch-reviewer` when you fix one of its findings or a maintainability change could affect behavior. For example, a change in state ownership needs a correctness check even after a clean initial review. Send the ledger, exact changes since its last pass, and fresh validation results. Limit verification to the affected findings and regressions the corrections could introduce.

After each round, check the replies together. Finish once the reviews cover the requested scope, all required checks and follow-ups are complete, and no blocker or scope decision remains. A formatting difference in a verdict alone never warrants another review.

Continue only for a verified defect with an in-scope correction and a concrete reason to expect it to work. Stop and present the ledger when fixes repeat, move the failure elsewhere, or reveal a design problem. If the evidence cannot resolve competing findings, explain which decision requires the user's input.

## Outcome

Return the comparison and outcome with each reviewer's session path. List the findings and their dispositions, then describe what you verified and any gaps in coverage.

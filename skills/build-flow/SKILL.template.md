---
name: build-flow
description: Plan, obtain approval, implement and validate a change, then coordinate independent parallel reviews and verify corrections.
disable-model-invocation: true
---

{% set planner_mode = named.planner if named.planner is defined else "self" %}
{% set executor_mode = named.executor if named.executor is defined else "auto" %}
{% set unknown_options = "" %}
{% for key, value in named %}
{% if key not in ["planner", "skip-critic", "executor", "skip-maintainability"] %}
{% set unknown_options = unknown_options + " --" + key %}
{% endif %}
{% endfor %}
{% set has_separator = all_args.match(r/^(?:(?:--(?:planner|executor)(?:=|\s+)[a-z]+|--skip-(?:critic|maintainability))\s+)*--\s+\S/) %}
{% set error = "" %}
{% if unknown_options %}
{% set error = "Unsupported options:" + unknown_options %}
{% elif planner_mode not in ["self", "delegate"] %}
{% set error = "Choose `--planner=self` or `--planner=delegate` (space-separated values also work)." %}
{% elif executor_mode not in ["auto", "direct", "orchestrate"] %}
{% set error = "Choose `--executor=auto`, `--executor=direct`, or `--executor=orchestrate` (space-separated values also work)." %}
{% elif named["skip-critic"] is defined and named["skip-critic"] !== true %}
{% set error = "`--skip-critic` takes no value. Put `--` before the task." %}
{% elif named["skip-maintainability"] is defined and named["skip-maintainability"] !== true %}
{% set error = "`--skip-maintainability` takes no value. Put `--` before the task." %}
{% elif not has_separator %}
{% set error = "Put any workflow options first, then `--`, then the task. Use `--` even with no options." %}
{% endif %}

{% if error %}
## Configuration error

{{ error }} Report the error and stop without acting on the trailing request.

```text
/skill:build-flow -- <task>
/skill:build-flow [--planner=self|delegate] [--skip-critic] [--executor=auto|direct|orchestrate] [--skip-maintainability] -- <task>
```
{% else %}
# Build flow

Planner: `{{ planner_mode }}`
Plan critic: `{% if named["skip-critic"] is defined %}skipped{% else %}enabled{% endif %}`
Executor: `{{ executor_mode }}`
Maintainability review: `{% if named["skip-maintainability"] is defined %}skipped{% else %}enabled{% endif %}`

Use these settings throughout. In the raw invocation after this skill block, the first standalone `--` ends the options. Preserve everything after that separator as the verbatim task, including apostrophes, quotes, line breaks, and any further flags or separators.

Check that the required Pi roles, subagent tools, and `interview` are available. The protocols below already include `../delegate/SKILL.md`, `../plan/SKILL.md`, {% if executor_mode != "direct" %}`../orchestrate/SKILL.md`, {% endif %}and `../review/SKILL.md` in full, so do not re-read those files. Follow the included Direct delegation section throughout, apply each other protocol only at its named step, and return here. Where Build flow sets options, permissions, preset timing, or stopping points, follow Build flow over an included protocol's standalone defaults. Keep the plan path, decisions, outstanding checks, and each child's session path in the conversation so you can resume after an interruption.

## 1. Plan

Follow the included Planning section with the settings above{% if planner_mode == "self" %}, keeping any active `planning` preset until Step 2 records approval{% endif %}. Stop before approval while any required critique or blocking decision remains incomplete.

## 2. Agree on the plan and route

{% if executor_mode == "auto" %}
Recommend direct implementation unless delegation offers a concrete benefit, and offer the user direct implementation, orchestration, or plan revisions.
{% else %}
Keep the requested `{{ executor_mode }}` route and offer approval or plan revisions.
{% endif %}

Present the plan path, affected files, new responsibilities, operational costs, execution route, and review settings via `interview` with `async: false`. Require a completed submission approving both plan and route. Record it as described in Direct delegation. After revisions, recheck the affected decisions and obtain approval of the revised plan before proceeding.

{% if planner_mode == "self" %}
Once you've recorded approval, call `restore_preset({})` on its own if your `planning` preset is still active. Wait for confirmation before implementing the plan or dispatching workers.
{% endif %}

## 3. Implement and validate

{% if executor_mode == "direct" %}
Implement the approved plan yourself.
{% elif executor_mode == "orchestrate" %}
Follow Orchestrate with the approved plan, leaving staging for Step 5.
{% else %}
Implement the approved plan yourself for the direct route, or follow Orchestrate for delegated execution, leaving staging for Step 5.
{% endif %}

Check each acceptance condition and run the required tests, builds, static checks, and applicable manual checks. Resolve failures caused by this work and distinguish unrelated baseline failures. Inspect Git status and the complete diff, including untracked files, and account for each change against the plan. Stop for renewed approval before adding responsibilities outside that boundary.

## 4. Review

Follow Review for all scoped uncommitted changes against HEAD in each writable repository, {% if named["skip-maintainability"] is defined %}skipping `maintainability-reviewer`{% else %}running `maintainability-reviewer` in parallel{% endif %}. Include validation evidence and authorize in-scope corrections by the approved route. Complete the follow-up verification in Review before closing the build.

## 5. Finish

Check the final changes and validation against the original request, decisions, plan, and review dispositions. Report incomplete work as blocked with the missing evidence and recovery paths. Otherwise stage only intended files as permitted, and report the plan, implementation, verification, review outcome, and remaining limitations.

## Included protocols

{% skill "../delegate" %}

{% skill "../plan" %}

{% if executor_mode != "direct" %}
{% skill "../orchestrate" %}
{% endif %}

{% skill "../review" %}
{% endif %}

---
name: review-flow
description: Coordinate independent parallel reviews of an existing change, then apply and verify corrections.
disable-model-invocation: true
---

{% set unknown_options = "" %}
{% for key, value in named %}
{% if key != "skip-maintainability" %}
{% set unknown_options = unknown_options + " --" + key %}
{% endif %}
{% endfor %}
{% set has_separator = all_args.match(r/^(?:--skip-maintainability\s+)?--\s+\S/) %}
{% set error = "" %}
{% if unknown_options %}
{% set error = "Unsupported options:" + unknown_options %}
{% elif named["skip-maintainability"] is defined and named["skip-maintainability"] !== true %}
{% set error = "`--skip-maintainability` takes no value. Put `--` before the task." %}
{% elif not has_separator %}
{% set error = "Put any workflow options first, then `--`, then the task. Use `--` even with no options." %}
{% endif %}

{% if error %}
## Configuration error

{{ error }} Report the error and stop without acting on the trailing request.

```text
/skill:review-flow -- <task>
/skill:review-flow [--skip-maintainability] -- <task>
```
{% else %}
# Review flow

Maintainability review: `{% if named["skip-maintainability"] is defined %}skipped{% else %}enabled{% endif %}`

Use this setting throughout. In the raw invocation after this skill block, the first standalone `--` ends the options. Preserve everything after that separator as the verbatim task, including apostrophes, quotes, line breaks, and any further flags or separators.

Check that the required Pi roles and subagent tools are available. The protocols below already include `../delegate/SKILL.md` and `../review/SKILL.md` in full, so do not re-read those files. Follow the included Direct delegation section throughout, apply Review only at Step 2, and return here. Where Review flow sets options, permissions, or stopping points, follow Review flow over an included protocol's standalone defaults. Keep the original request, decisions, outstanding checks, and each child's session path in the conversation so you can resume after an interruption.

## 1. Establish the boundary

Use the task, the files it names, and the session history to identify what the change should do. The user's instructions and approved decisions define what you may fix. A reference to a plan or specification does not imply approval of its proposals. If the intended behavior is unclear, ask the user before launching reviewers.

Unless the task names a comparison, review all scoped uncommitted changes against HEAD in each writable repository. Collect the validation already run on the change and note its limits.

## 2. Review

Start with fresh reviewers unless the user explicitly asks to continue an earlier review. When continuing, check which changes each reviewer covered. Apply Review's follow-up rules to prior findings and their fixes. Send any other unreviewed changes to fresh reviewers.

Follow Review for the comparison. {% if named["skip-maintainability"] is defined %}Skip `maintainability-reviewer`.{% else %}For fresh reviews, run `maintainability-reviewer` in parallel.{% endif %} Include the validation evidence. Invoking this workflow authorizes verified corrections within the approved boundary. Complete the follow-up verification in Review before finishing.

## 3. Finish

Check the final changes and validation against the original request, approved decisions, and review dispositions. Report incomplete work as blocked with the missing evidence and recovery paths. Otherwise stage only intended files as permitted, and report the comparison, review outcome, corrections, verification, and remaining limitations.

## Included protocols

{% skill "../delegate" %}

{% skill "../review" %}
{% endif %}

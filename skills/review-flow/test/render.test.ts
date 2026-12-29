import assert from "node:assert/strict";
import { dirname } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readPromptExpansion } from "../../../extensions/_shared/prompt-expansion.ts";
import { renderTemplateInvocation } from "../../../extensions/skill-templates/render.ts";
import type { TemplateSkill } from "../../../extensions/skill-templates/types.ts";

const filePath = fileURLToPath(new URL("../SKILL.template.md", import.meta.url));
const skill: TemplateSkill = {
  name: "review-flow",
  description: "Review workflow for an existing change",
  filePath,
  baseDir: dirname(filePath),
  hasFallbackSkill: false,
};

function render(rawArgs: string) {
  return renderTemplateInvocation({ skill, rawArgs }).renderedBody;
}

test("defaults run both reviewers without planning or implementation stages", () => {
  const body = render("-- Review the upload changes");
  assert.match(body, /Maintainability review: `enabled`/);
  assert.match(body, /`patch-reviewer`/);
  assert.match(body, /`maintainability-reviewer`/);
  assert.match(body, /`session_entries`/);
  assert.doesNotMatch(body, /`plan-critic`/);
  assert.doesNotMatch(body, /^# Orchestrate$/m);
});

test("--skip-maintainability is reported without removing correctness review", () => {
  const body = render("--skip-maintainability -- Review the upload changes");
  assert.match(body, /Maintainability review: `skipped`/);
  assert.match(body, /`patch-reviewer`/);
});

for (const rawArgs of [
  "",
  "--",
  "Review the upload changes",
  "Fix the --dry-run flag",
  "Review the user's form -- --skip-maintainability",
  "--skip-maintainability --",
  "--skip-maintainability=false -- task",
  "--skip-maintainability task",
  "--planner=delegate -- task",
  "--unknown -- task",
]) {
  test(`invalid invocation ${JSON.stringify(rawArgs)} returns only a configuration error`, () => {
    const renderedBody = render(rawArgs);
    assert.match(renderedBody, /## Configuration error/);
    assert.doesNotMatch(renderedBody, /`patch-reviewer`|`session_entries`/);
  });
}

test("the task after the first separator stays verbatim", () => {
  const rawArgs = `--skip-maintainability -- Don't convert {"id":"007"} to {"id":7} -- especially here.
Keep the two spaces in "a  b" and the --skip-maintainability text.`;
  const { invocationText, renderedBody } = renderTemplateInvocation({ skill, rawArgs });
  assert.match(renderedBody, /Maintainability review: `skipped`/);
  const expansion = readPromptExpansion(invocationText);
  assert.ok(expansion);
  const userText = expansion.userTextRanges.map(([start, end]) => expansion.text.slice(start, end));
  assert.deepEqual(userText, [rawArgs]);
});

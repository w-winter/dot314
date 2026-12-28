import assert from "node:assert/strict";
import { dirname } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readPromptExpansion } from "../../../extensions/_shared/prompt-expansion.ts";
import { renderTemplateInvocation } from "../../../extensions/skill-templates/render.ts";
import type { TemplateSkill } from "../../../extensions/skill-templates/types.ts";

const filePath = fileURLToPath(new URL("../SKILL.template.md", import.meta.url));
const skill: TemplateSkill = {
  name: "build-flow",
  description: "Complete direct build workflow",
  filePath,
  baseDir: dirname(filePath),
  hasFallbackSkill: false,
};

function render(rawArgs: string) {
  return renderTemplateInvocation({ skill, rawArgs }).renderedBody;
}

test("defaults select coordinator planning, critique, route approval, and both reviewers", () => {
  const body = render("-- Implement uploads");
  assert.match(body, /Planner: `self`/);
  assert.match(body, /Plan critic: `enabled`/);
  assert.match(body, /Executor: `auto`/);
  assert.match(body, /Maintainability review: `enabled`/);
  assert.match(body, /`interview`/);
  assert.match(body, /`planner`/);
  assert.match(body, /`plan-critic`/);
  assert.match(body, /`implementer`/);
  assert.match(body, /`patch-reviewer`/);
  assert.match(body, /`maintainability-reviewer`/);
  assert.match(body, /`session_entries`/);
  assert.match(body, /interactive: false/);
});

test("explicit settings override defaults without removing correctness review", () => {
  const body = render("--planner=delegate --skip-critic --executor=direct --skip-maintainability -- Implement uploads");
  assert.match(body, /Planner: `delegate`/);
  assert.match(body, /Plan critic: `skipped`/);
  assert.match(body, /Executor: `direct`/);
  assert.match(body, /Maintainability review: `skipped`/);
  assert.match(body, /`patch-reviewer`/);
  assert.doesNotMatch(body, /^# Orchestrate$/m);
});

test("space-separated option values and bare separator work cleanly", () => {
  const spaced = render("--planner delegate --executor orchestrate -- Implement uploads");
  assert.match(spaced, /Planner: `delegate`/);
  assert.match(spaced, /Executor: `orchestrate`/);
  assert.match(spaced, /^# Orchestrate$/m);

  const bareSep = render("-- Fix the --dry-run flag");
  assert.match(bareSep, /Planner: `self`/);
  assert.match(bareSep, /Executor: `auto`/);
  assert.doesNotMatch(bareSep, /## Configuration error/);
});

for (const rawArgs of [
  "",
  "   ",
  "--",
  "Implement uploads",
  "Fix the user's form --planner=delegate",
  "Fix the login form --planner=delegate",
  "Fix the user's form --planner delegate",
  "Fix the --dry-run flag",
  "--planner=delegate Fix the user's form",
  "--planner delegate Fix the user's form",
  "Fix the user's form -- --planner=delegate",
  "--planner=delegate --",
  '--planner="delegate" -- task',
  "--planner=wrong -- task",
  "--planner wrong -- task",
  "--planner= -- task",
  "--planner -- task",
  "--skip-critic=false -- task",
  "--skip-critic task",
  "--executor=wrong -- task",
  "--executor wrong -- task",
  "--executor -- task",
  "--skip-maintainability=false -- task",
  "--skip-maintainability task",
  "--unknown -- task",
]) {
  test(`invalid invocation ${JSON.stringify(rawArgs)} returns only a configuration error`, () => {
    const renderedBody = render(rawArgs);
    assert.match(renderedBody, /## Configuration error/);
    assert.doesNotMatch(renderedBody, /`plan-critic`|`patch-reviewer`|`implementer`|`session_entries`/);
  });
}

test("the first separator leaves later double hyphens in the task", () => {
  const rawArgs = `-- Fix the user's form -- especially the timeout.
Keep the two spaces in "a  b".`;
  const { invocationText, renderedBody } = renderTemplateInvocation({ skill, rawArgs });
  assert.match(renderedBody, /Planner: `self`/);
  assert.match(renderedBody, /Executor: `auto`/);
  const expansion = readPromptExpansion(invocationText);
  assert.ok(expansion);
  const userText = expansion.userTextRanges.map(([start, end]) => expansion.text.slice(start, end));
  assert.deepEqual(userText, [rawArgs]);
});

test("options before -- preserve apostrophes, quotes, line breaks, and flag-like text verbatim", () => {
  const rawArgs = `--planner delegate -- Don't convert {"id":"007"} to {"id":7}.
Keep the two spaces in "a  b" and document --executor=direct --planner=self.`;
  const { invocationText, renderedBody } = renderTemplateInvocation({ skill, rawArgs });
  assert.match(renderedBody, /Planner: `delegate`/);
  assert.match(renderedBody, /Executor: `auto`/);
  const expansion = readPromptExpansion(invocationText);
  assert.ok(expansion);
  const userText = expansion.userTextRanges.map(([start, end]) => expansion.text.slice(start, end));
  assert.deepEqual(userText, [rawArgs]);
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { extractSnippets } from "./snippets.ts";

test("a shell prompt line followed by prose becomes its own snippet", () => {
	const text = ["Run this:", "$ npm test", "> -- --watch", "Then check the output."].join("\n");
	const snippets = extractSnippets(text, "m1", "assistant", 1, true, 10);
	assert.deepEqual(
		snippets.map((snippet) => snippet.content),
		["npm test\n-- --watch"],
	);
});

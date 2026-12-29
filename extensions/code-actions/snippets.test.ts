import assert from "node:assert/strict";
import { test } from "node:test";

import { extractSnippets, truncatePreview } from "./snippets.ts";

test("a shell prompt line followed by prose becomes its own snippet", () => {
	const text = ["Run this:", "$ npm test", "> -- --watch", "Then check the output."].join("\n");
	const snippets = extractSnippets(text, "m1", "assistant", 1, true, 10);
	assert.deepEqual(
		snippets.map((snippet) => snippet.content),
		["npm test\n-- --watch"],
	);
});

test("truncatePreview cuts ASCII text to width with an ellipsis", () => {
	assert.equal(truncatePreview("abcdefghij", 6), "abcde…");
});

test("truncatePreview keeps a whole emoji that fits before the ellipsis", () => {
	assert.equal(truncatePreview("a😀bcd", 5), "a😀b…");
});

test("truncatePreview drops an emoji that would be cut in half", () => {
	assert.equal(truncatePreview("aa😀b", 4), "aa…");
});

test("truncatePreview returns 50 letters and an ellipsis when an emoji crosses the edge", () => {
	assert.equal(truncatePreview(`${"a".repeat(50)}😀tail`, 52), `${"a".repeat(50)}…`);
});

test("truncatePreview returns text unchanged when it exactly fits", () => {
	assert.equal(truncatePreview("a😀", 3), "a😀");
});

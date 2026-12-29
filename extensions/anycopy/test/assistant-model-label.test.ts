import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters } from "node:util";
import { initTheme, TreeSelectorComponent, type SessionTreeNode } from "@earendil-works/pi-coding-agent";

import { installAssistantModelLabels } from "../../_shared/tree-picker.ts";

initTheme("dark", false);

const createAssistantNode = (
	id: string,
	parentId: string,
	model: string,
	text: string,
	children: SessionTreeNode[],
): SessionTreeNode => ({
	entry: {
		type: "message", id, parentId, timestamp: "2026-09-05T00:00:01Z",
		message: {
			role: "assistant", content: [{ type: "text", text }], api: "anthropic-messages", provider: "example", model,
			usage: {
				input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "stop", timestamp: 2,
		},
	},
	children,
});

const createTree = (): SessionTreeNode[] => [{
	entry: {
		type: "message", id: "user", parentId: null, timestamp: "2026-09-05T00:00:00Z",
		message: { role: "user", content: "quote assistant: verbatim", timestamp: 1 },
	},
	children: [
		createAssistantNode("first", "user", "model-a", "you wrote assistant: verbatim", [
			createAssistantNode("second", "first", "model-b", "focused reply", []),
		]),
	],
}];

test("assistant rows switch between the role and each reply's own model without altering message text", () => {
	const selector = new TreeSelectorComponent(createTree(), "second", 20, () => {}, () => {});
	let showModelNames = false;
	installAssistantModelLabels(selector, () => showModelNames);
	const renderRows = (): string =>
		selector.getTreeList().render(100).map((line) => stripVTControlCharacters(line)).join("\n");

	const roleRows = renderRows();
	assert.match(roleRows, /assistant: you wrote assistant: verbatim/);
	assert.match(roleRows, /assistant: focused reply/);

	showModelNames = true;
	const modelRows = renderRows();
	assert.match(modelRows, /user: quote assistant: verbatim/);
	assert.match(modelRows, /model-a: you wrote assistant: verbatim/);
	assert.match(modelRows, /model-b: focused reply/);

	showModelNames = false;
	assert.equal(renderRows(), roleRows);
});

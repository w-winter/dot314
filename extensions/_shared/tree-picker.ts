import type { SessionEntry, SessionTreeNode, TreeSelectorComponent } from "@earendil-works/pi-coding-agent";
import { matchesKey, type KeyId } from "@earendil-works/pi-tui";

type RowTextRenderer = (node: SessionTreeNode, isSelected: boolean) => string;

const NATIVE_ASSISTANT_LABEL = "assistant: ";

export const DEFAULT_MODEL_NAME_KEY = "shift+m";

export function parseModelNameToggleKey(value: unknown = DEFAULT_MODEL_NAME_KEY): KeyId {
	if (typeof value !== "string" || !value.trim()) throw new Error("keys.toggleModelNames must be a nonblank key name");
	// SAFETY: matchesKey parses the supplied string and never matches an unrecognized combination.
	return value as KeyId;
}

export function pickerTreeRows(terminalRows: number, previewExpanded: boolean): number {
	// Pi allocates half the selector height to tree rows.
	const selectorRatio = previewExpanded ? 0.3 : 0.65;
	return Math.max(1, Math.floor(terminalRows * selectorRatio / 2));
}

export function previewScrollDelta(data: string, previewHeight: number): number {
	if (matchesKey(data, "shift+up")) return -1;
	if (matchesKey(data, "shift+down")) return 1;
	const page = Math.max(1, previewHeight - 1);
	if (matchesKey(data, "shift+pageUp")) return -page;
	if (matchesKey(data, "shift+pageDown")) return page;
	return 0;
}

export function validateTreeRowRenderer(selector: TreeSelectorComponent): boolean {
	return typeof selector.getTreeList()["getEntryDisplayText"] === "function";
}

/** Model ID recorded on an assistant reply, without its provider; undefined for every other entry. */
export const getAssistantModelName = (entry: SessionEntry): string | undefined =>
	entry.type === "message" && entry.message.role === "assistant" ? entry.message.model : undefined;

/** Label assistant rows with the model ID recorded on each reply while `shouldShowModelNames` returns true. */
export const installAssistantModelLabels = (
	selector: TreeSelectorComponent,
	shouldShowModelNames: () => boolean,
): void => {
	// Pi exposes no row-label hook; relabel before its layout so truncation accounts for the model name.
	const list = selector.getTreeList();
	const getEntryDisplayText: RowTextRenderer = list["getEntryDisplayText"].bind(list);
	const getLabeledDisplayText: RowTextRenderer = (node, isSelected) => {
		const text = getEntryDisplayText(node, isSelected);
		const model = getAssistantModelName(node.entry);
		if (!shouldShowModelNames() || model === undefined) return text;
		return text.replace(NATIVE_ASSISTANT_LABEL, () => `${model}: `);
	};
	list["getEntryDisplayText"] = getLabeledDisplayText;
};

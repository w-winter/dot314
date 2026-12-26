import type { SessionEntry, SessionTreeNode, TreeSelectorComponent } from "@earendil-works/pi-coding-agent";

type RowTextRenderer = (node: SessionTreeNode, isSelected: boolean) => string;

const NATIVE_ASSISTANT_LABEL = "assistant: ";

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

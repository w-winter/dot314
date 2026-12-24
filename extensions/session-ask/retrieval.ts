import { StringEnum } from "@earendil-works/pi-ai";
import { Type, type Static } from "typebox";

import { scopes, type RenderedEntry } from "./session-transcript.mts";

export const scopeSchema = StringEnum(scopes, {
    description: "branch (default) includes retired history. compacted: only retired entries. all: other branches too, only on explicit request.",
});
export const selectionFields = {
    sessionPath: Type.Optional(Type.String({ description: "Pi JSONL file, e.g. a session_lineage parent. Default: current session." })),
    scope: Type.Optional(scopeSchema),
    leafId: Type.Optional(Type.String({ description: "With scope all, select a specific branch by its leaf ID." })),
};

const DEFAULT_EXCERPT_CHARS = 4_000;
export const readFields = {
    entryId: Type.String({ minLength: 1, description: "Exact Pi entry ID, not a [#N] label." }),
    offset: Type.Optional(Type.Integer({ minimum: 0, description: "Start at this character offset (default 0)." })),
    maxChars: Type.Optional(Type.Integer({ minimum: 2, description: "Excerpt length (default 4000), capped by toolResultMaxChars." })),
};
export const sessionReadParams = Type.Object({ ...selectionFields, ...readFields });

/** Offsets address the message body in JS string units, never the generated header. */
export function readEntry(entries: readonly RenderedEntry[], params: Static<typeof sessionReadParams>, maxChars: number) {
    const { entryId, offset = 0 } = params;
    const matches = entries.filter(entry => entry.id === entryId);
    if (!matches.length) throw new Error("No readable entry in the selected scope: " + entryId);
    if (matches.length > 1) {
        throw new Error("Multiple revisions of " + entryId + ". Specify leafId: " + matches.map(entry => entry.leafId).join(", "));
    }
    const [entry] = matches;
    if (offset > entry.text.length) throw new Error("Offset exceeds message length: " + entry.text.length);
    let end = Math.min(entry.text.length, offset + Math.min(maxChars, params.maxChars ?? DEFAULT_EXCERPT_CHARS));
    if (end < entry.text.length && /[\uD800-\uDBFF]/.test(entry.text[end - 1])) end--;
    const more = end < entry.text.length ? " nextOffset=" + end : "";
    return entry.header + " offset=" + offset + more + "\n" + entry.text.slice(offset, end);
}

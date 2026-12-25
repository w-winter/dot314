import { CODEMODE_SOURCE_GRAMMAR, CodemodeSandbox } from "@earendil-works/pi-codemode";
import type { Tool } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { Check, Errors } from "typebox/value";

import { DEFAULT_PAGE_CHARS, entryRequest, querySchema, readEntryPage, type ReadLimits, type Transcript } from "./retrieval.ts";

const PI_CODEMODE_MEMORY_BYTES = 256 * 1024 * 1024;
const codeParameters = Type.Object({ code: Type.String({ minLength: 1 }) });

export function sessionCodeTool(maxChars: number) {
    const defaultChars = Math.min(DEFAULT_PAGE_CHARS, maxChars);
    return {
        name: "codemode",
        description: "Run JavaScript over the selected transcript. Only text(value) and return reach you. " +
            "const {entries, nextCursor} = await tools.session_entries({query:'term'}); " +
            "Each entry has entryId, index, role, timestamp, text, offset, compacted, optional nextOffset, tools, label, leafId. " +
            "Pass either {entryId, offset?, leafId?} for one entry, or scan options: query (literal, case insensitive, preview around first hit), " +
            "roles (array using session_answer role names), tool (name), fromEntryId (inclusive, with leafId if ambiguous), direction ('backward' by default or 'forward'), limit, cursor. " +
            "Repeat with cursor:nextCursor for more entries. Use entryId with offset:0 then nextOffset for full text. " +
            `Both forms take maxChars (default ${defaultChars}, up to ${maxChars}) and includeToolCalls:false to omit assistant tool calls. No filesystem or other tools.`,
        parameters: codeParameters,
        constrainedSampling: { type: "grammar", variants: { openai_lark: CODEMODE_SOURCE_GRAMMAR } },
    } satisfies Tool;
}

export async function runSessionCode(
    code: string, transcript: Transcript, limits: ReadLimits, signal: AbortSignal | undefined,
): Promise<string> {
    const sandbox = new CodemodeSandbox({
        memoryLimitBytes: PI_CODEMODE_MEMORY_BYTES,
        tools: [{
            name: "session_entries",
            execute(args, context) {
                const input = args === undefined ? {} : args;
                if (!Check(querySchema, input)) {
                    const reasons = Errors(querySchema, input)
                        .filter(error => error.keyword !== "boolean")
                        .map(error => {
                            const field = error.instancePath.slice(1);
                            const detail = error.keyword === "additionalProperties" || error.keyword === "enum"
                                ? ": " + Object.values(error.params).flat().join(", ")
                                : "";
                            return [field, error.message + detail].filter(Boolean).join(" ");
                        });
                    throw new Error("Invalid session_entries arguments: " + (reasons.join("; ") || "expected an options object"));
                }
                return readEntryPage(transcript, entryRequest(input), limits, context.signal);
            },
        }],
    });
    try {
        const result = await sandbox.execute(code, { signal });
        if (!result.ok) throw new Error(result.error.stack ?? result.error.message);
        const output = result.output.map(item => {
            if (item.type !== "text") throw new Error("codemode accepts text output only");
            return item.text;
        });
        if (result.value !== undefined) output.push(JSON.stringify(result.value));
        return output.join("\n") || "(no output)";
    } finally {
        await sandbox.close();
    }
}

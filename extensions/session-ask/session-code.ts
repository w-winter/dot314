import { CODEMODE_SOURCE_GRAMMAR, CodemodeSandbox } from "@earendil-works/pi-codemode";
import type { Tool } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import type { RenderedEntry } from "./session-transcript.mts";

const PI_CODEMODE_MEMORY_BYTES = 256 * 1024 * 1024;

export const sessionCodeTool = {
    name: "session_code",
    description: "Analyze this transcript with JavaScript. Each await tools.read_entries() returns the next page of " +
        "{index, id, type, timestamp, text}, then []. Each script starts at the beginning. Use text() or return for selected evidence.",
    parameters: Type.Object({ code: Type.String({ minLength: 1 }) }),
    constrainedSampling: { type: "grammar", variants: { openai_lark: CODEMODE_SOURCE_GRAMMAR } },
} satisfies Tool;

export async function runSessionCode(
    code: string, entries: readonly RenderedEntry[], pageSize: number, signal: AbortSignal | undefined,
): Promise<string> {
    let offset = 0;
    const sandbox = new CodemodeSandbox({
        memoryLimitBytes: PI_CODEMODE_MEMORY_BYTES,
        tools: [{
            name: "read_entries",
            execute() {
                const page = entries.slice(offset, offset + pageSize);
                offset += page.length;
                return page.map(({ index, id, type, timestamp, lines }) => ({
                    index, id, type, timestamp, text: lines.join("\n"),
                }));
            },
        }],
    });
    try {
        const result = await sandbox.execute(code, { signal });
        if (!result.ok) throw new Error(result.error.stack ?? result.error.message);
        const output = result.output.map(item => {
            if (item.type !== "text") throw new Error("session_code accepts text output only");
            return item.text;
        });
        if (result.value !== undefined) output.push(JSON.stringify(result.value));
        return output.join("\n") || "(no output)";
    } finally {
        await sandbox.close();
    }
}

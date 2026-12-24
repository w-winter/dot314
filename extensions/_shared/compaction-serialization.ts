import { contentText, type Message } from "@earendil-works/pi-ai";
import { serializeConversation } from "@earendil-works/pi-coding-agent";

export function moveBeforeSplitSurrogate(sourceText: string, startOffset: number, endOffset: number): number {
    if (endOffset <= startOffset || endOffset >= sourceText.length) return endOffset;
    const previousCodeUnit = sourceText.charCodeAt(endOffset - 1);
    const nextCodeUnit = sourceText.charCodeAt(endOffset);
    const splitsSurrogatePair = previousCodeUnit >= 0xD800
        && previousCodeUnit <= 0xDBFF
        && nextCodeUnit >= 0xDC00
        && nextCodeUnit <= 0xDFFF;
    return splitsSurrogatePair ? endOffset - 1 : endOffset;
}

function truncateToolResult(text: string, maxChars: number | null): string {
    if (maxChars === null || text.length <= maxChars) return text;

    const end = moveBeforeSplitSurrogate(text, 0, maxChars);
    return `${text.slice(0, end)}\n\n[... ${text.length - end} more characters truncated]`;
}

function fitToolResult(text: string, configured: number | null, reduced: number | null): string {
    const original = truncateToolResult(text, configured);
    if (reduced === null || text.length <= reduced) return original;
    const candidate = truncateToolResult(text, reduced);
    // A truncation notice can cost more than the omitted text, especially for short acknowledgements.
    return Buffer.byteLength(candidate) < Buffer.byteLength(original) ? candidate : original;
}

/** Apply the configured character cap first. A tighter capacity limit may only reduce the byte count. */
export function serializeConversationForCompaction(
    messages: Message[], toolResultChars: number | null, reducedLimit: number | null = null,
): string {
    const parts: string[] = [];

    for (const message of messages) {
        if (message.role !== "toolResult") {
            const serializedMessage = serializeConversation([message]);
            if (serializedMessage) {
                parts.push(serializedMessage);
            }
            continue;
        }

        const content = contentText(message.content, "");
        if (content) {
            parts.push(`[Tool result]: ${fitToolResult(content, toolResultChars, reducedLimit)}`);
        }
    }

    return parts.join("\n\n");
}

// Tool-heavy prompts measured about 2.35 bytes/token on Opus and 3.83 with o200k_base at the dense end.
const DENSE_BYTES_PER_TOKEN = 2;
const GPT_BYTES_PER_TOKEN = 3;

export function estimateInputTokens(text: string, modelId: string): number {
    const bytesPerToken = modelId.startsWith("gpt-") ? GPT_BYTES_PER_TOKEN : DENSE_BYTES_PER_TOKEN;
    return Math.ceil(Buffer.byteLength(text) / bytesPerToken);
}

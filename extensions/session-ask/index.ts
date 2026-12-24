/*
 * session-ask
 *
 * Extension command for asking questions about the current (or any) Pi session JSONL file
 * without loading the full session into the current model context.
 *
 */

import type { Message, ModelThinkingLevel as ThinkingLevel, Tool, ToolCall, ToolResultMessage, Usage } from "@earendil-works/pi-ai";
import {
    BorderedLoader,
    parseFrontmatter as parseYamlFrontmatter,
    truncateLine,
    type ExtensionAPI,
    type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Check } from "typebox/value";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { addUsage, answerTool, checkAnswer, formatAnswer, investigationInstructions } from "./answer.ts";
import { createPccCodeModeToolRegistrar } from "./pcc-code-mode-bridge.ts";
import {
    expandHomePath,
    getParentSessionChain,
    formatEntry,
    renderTranscript,
    resolveSession,
    type Scope,
    type TranscriptSelection,
    readSessionHeaderFromJsonl,
} from "./session-transcript.mts";
import { runSessionCode, sessionCodeTool } from "./session-code.ts";
import { analystReadTool, readEntry, scopeSchema, searchEntries, searchTool, selectionFields, sessionReadParams, windowTool } from "./retrieval.ts";

const VALID_THINKING_LEVELS: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

type SessionAskModelConfig = {
    provider: string;
    id: string;
    thinkingLevel?: ThinkingLevel;
};

type ExtensionConfig = {
    /**
     * Name of an agent definition under ~/.pi/agent/agents/<name>.md (frontmatter supported)
     *
     * If absent or missing, a built-in default prompt is used.
     */
    agentName?: string;

    /**
     * Optional explicit path to an agent definition file (absolute, or relative to ~/.pi/agent/agents)
     */
    agentPath?: string;

    /**
     * If true, inject a minimal fork-lineage note into the system prompt at agent start
     *
     * This makes the model aware the current session has ancestors and nudges it to use
     * `session_lineage()` / `session_ask()` when needed
     */
    injectForkHintSystemPrompt: boolean;

    /** Use the first registered model with configured authentication. */
    sessionAskModels: SessionAskModelConfig[];

    /** Default thinking level (can be overridden per-model or by agent frontmatter) */
    thinkingLevel: ThinkingLevel;

    /** Max LLM turns in the internal exploration loop */
    maxTurns: number;

    /** Truncate tool results to keep the session-ask model context small */
    toolResultMaxChars: number;

    /** Max number of concurrent tool calls per turn */
    toolCallConcurrency: number;

    /** Max search results returned by session_search */
    maxSearchResults: number;

    /** Max entries per session_window or script page */
    maxReadEntries: number;
};

const DEFAULT_CONFIG: ExtensionConfig = {
    agentName: "session-ask-analyst",

    injectForkHintSystemPrompt: true,

    sessionAskModels: [],
    thinkingLevel: "medium",

    maxTurns: 18,
    toolResultMaxChars: 45000,
    toolCallConcurrency: 6,

    maxSearchResults: 40,
    maxReadEntries: 80,
};

function normalizeThinkingLevel(value: unknown): ThinkingLevel | undefined {
    if (typeof value !== "string") return undefined;
    const lower = value.toLowerCase().trim() as ThinkingLevel;
    return VALID_THINKING_LEVELS.includes(lower) ? lower : undefined;
}

function loadConfig(): ExtensionConfig {
    const extensionDir = path.dirname(fileURLToPath(import.meta.url));
    const configPath = path.join(extensionDir, "config.json");

    if (!fs.existsSync(configPath)) {
        return DEFAULT_CONFIG;
    }

    try {
        const parsed = JSON.parse(fs.readFileSync(configPath, "utf8")) as Partial<ExtensionConfig>;

        const agentName = typeof parsed.agentName === "string" ? parsed.agentName.trim() : DEFAULT_CONFIG.agentName;
        const agentPath = typeof parsed.agentPath === "string" ? parsed.agentPath.trim() : undefined;

        const injectForkHintSystemPrompt = typeof parsed.injectForkHintSystemPrompt === "boolean"
            ? parsed.injectForkHintSystemPrompt
            : DEFAULT_CONFIG.injectForkHintSystemPrompt;

        const sessionAskModels = Array.isArray(parsed.sessionAskModels)
            ? parsed.sessionAskModels
                .filter((m: any) => m && typeof m.provider === "string" && typeof m.id === "string")
                .map((m: any) => ({
                    provider: m.provider,
                    id: m.id,
                    thinkingLevel: normalizeThinkingLevel(m.thinkingLevel),
                }))
            : DEFAULT_CONFIG.sessionAskModels;

        const thinkingLevel = normalizeThinkingLevel(parsed.thinkingLevel) ?? DEFAULT_CONFIG.thinkingLevel;

        const maxTurns = typeof parsed.maxTurns === "number" && parsed.maxTurns > 0
            ? Math.floor(parsed.maxTurns)
            : DEFAULT_CONFIG.maxTurns;

        const toolResultMaxChars = typeof parsed.toolResultMaxChars === "number" && parsed.toolResultMaxChars > 0
            ? Math.floor(parsed.toolResultMaxChars)
            : DEFAULT_CONFIG.toolResultMaxChars;

        const toolCallConcurrency = typeof parsed.toolCallConcurrency === "number" && parsed.toolCallConcurrency > 0
            ? Math.floor(parsed.toolCallConcurrency)
            : DEFAULT_CONFIG.toolCallConcurrency;

        const maxSearchResults = typeof parsed.maxSearchResults === "number" && parsed.maxSearchResults > 0
            ? Math.floor(parsed.maxSearchResults)
            : DEFAULT_CONFIG.maxSearchResults;

        const maxReadEntries = typeof parsed.maxReadEntries === "number" && parsed.maxReadEntries > 0
            ? Math.floor(parsed.maxReadEntries)
            : DEFAULT_CONFIG.maxReadEntries;

        return {
            agentName,
            agentPath,
            injectForkHintSystemPrompt,
            sessionAskModels,
            thinkingLevel,
            maxTurns,
            toolResultMaxChars,
            toolCallConcurrency,
            maxSearchResults,
            maxReadEntries,
        };
    } catch {
        return DEFAULT_CONFIG;
    }
}

type AgentSpec = {
    name?: string;
    model?: { provider: string; id: string };
    thinkingLevel?: ThinkingLevel;
    systemPrompt: string;
};

function parseAgentMarkdown(markdown: string): { frontmatter: Record<string, string>; body: string } {
    const { frontmatter, body } = parseYamlFrontmatter<Record<string, unknown>>(markdown ?? "");

    // Preserve v1 behavior: provide a flat, lower-cased string map
    // (the old parser only supported `key: value` lines and always produced strings)
    const normalized: Record<string, string> = {};

    for (const [rawKey, rawValue] of Object.entries(frontmatter ?? {})) {
        const key = rawKey.toLowerCase().trim();
        if (!key) continue;

        const value = (() => {
            if (typeof rawValue === "string") return rawValue.trim();
            if (typeof rawValue === "number" || typeof rawValue === "boolean") return String(rawValue);
            return "";
        })();

        if (!value) continue;
        normalized[key] = value;
    }

    return { frontmatter: normalized, body: (body ?? "").trim() };
}

function parseAgentModel(value: string | undefined): { provider: string; id: string } | undefined {
    if (!value) return undefined;
    const trimmed = value.trim();
    if (!trimmed) return undefined;

    // Prefer provider:id (matches many existing agent configs in this repo)
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx !== -1) {
        const provider = trimmed.slice(0, colonIdx).trim();
        const id = trimmed.slice(colonIdx + 1).trim();
        if (provider && id) return { provider, id };
    }

    // Fallback: provider/id
    const slashIdx = trimmed.indexOf("/");
    if (slashIdx !== -1) {
        const provider = trimmed.slice(0, slashIdx).trim();
        const id = trimmed.slice(slashIdx + 1).trim();
        if (provider && id) return { provider, id };
    }

    return undefined;
}

function loadAgentSpec(config: ExtensionConfig): AgentSpec {
    const defaultSystemPrompt = "You are a session transcript analyst. Give a concise answer from the available evidence.";

    const agentPath = (() => {
        if (config.agentPath) {
            return path.isAbsolute(config.agentPath)
                ? config.agentPath
                : path.join(homedir(), ".pi", "agent", "agents", config.agentPath);
        }
        if (config.agentName) {
            const fileName = config.agentName.endsWith(".md") ? config.agentName : `${config.agentName}.md`;
            return path.join(homedir(), ".pi", "agent", "agents", fileName);
        }
        return undefined;
    })();

    if (!agentPath || !fs.existsSync(agentPath)) {
        return { systemPrompt: defaultSystemPrompt };
    }

    try {
        const raw = fs.readFileSync(agentPath, "utf8");
        const { frontmatter, body } = parseAgentMarkdown(raw);

        const model = parseAgentModel(frontmatter["model"]);

        const thinking =
            normalizeThinkingLevel(frontmatter["thinking level"]) ??
            normalizeThinkingLevel(frontmatter["thinking_level"]) ??
            normalizeThinkingLevel(frontmatter["thinkinglevel"]) ??
            normalizeThinkingLevel(frontmatter["thinking"]);

        return {
            name: frontmatter["name"],
            model,
            thinkingLevel: thinking,
            systemPrompt: body || defaultSystemPrompt,
        };
    } catch {
        return { systemPrompt: defaultSystemPrompt };
    }
}

async function mapWithConcurrency<T, U>(
    items: T[],
    concurrency: number,
    mapper: (item: T, index: number) => Promise<U>,
): Promise<U[]> {
    if (items.length === 0) return [];

    const effectiveConcurrency = Math.max(1, Math.floor(concurrency));
    const results: U[] = new Array(items.length);

    let nextIndex = 0;
    const worker = async () => {
        while (true) {
            const currentIndex = nextIndex;
            nextIndex += 1;
            if (currentIndex >= items.length) return;
            results[currentIndex] = await mapper(items[currentIndex], currentIndex);
        }
    };

    const workerCount = Math.min(effectiveConcurrency, items.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    return results;
}

// Parse command arguments respecting quoted strings (bash-style)
// NOTE: kept behavior-identical to the original session-ask implementation
function parseCommandArgs(input: string): string[] {
    const args: string[] = [];
    let current = "";
    let quote: '"' | "'" | null = null;

    for (let i = 0; i < input.length; i += 1) {
        const ch = input[i];

        if (quote) {
            if (ch === quote) {
                quote = null;
            } else {
                current += ch;
            }
            continue;
        }

        if (ch === '"' || ch === "'") {
            quote = ch;
            continue;
        }

        if (/\s/.test(ch)) {
            if (current) {
                args.push(current);
                current = "";
            }
            continue;
        }

        current += ch;
    }

    if (current) args.push(current);
    return args;
}

function parseSessionAskArgs(raw: string) {
    const parts = parseCommandArgs(raw);
    let sessionPath: string | undefined;
    let scope: Scope = "branch";
    const questionParts: string[] = [];

    for (let i = 0; i < parts.length; i += 1) {
        if (parts[i] === "--path") {
            sessionPath = parts[++i];
            if (!sessionPath) throw new Error("--path requires a Pi session file");
        } else if (parts[i] === "--scope") {
            const value = parts[++i];
            if (!Check(scopeSchema, value)) throw new Error("--scope must be branch, compacted or all");
            scope = value;
        } else {
            questionParts.push(parts[i]);
        }
    }

    return { question: questionParts.join(" ").trim(), sessionPath, scope };
}

type RunSessionAskParams = TranscriptSelection & {
    question: string;
    sessionPath?: string;
    ctx: ExtensionContext;
    signal: AbortSignal | undefined;
    config: ExtensionConfig;
};

async function runSessionAsk(params: RunSessionAskParams) {
    const started = performance.now();
    const controller = new AbortController();
    const signal = params.signal ? AbortSignal.any([params.signal, controller.signal]) : controller.signal;
    const usage: Usage = {
        input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };
    try {
        const { text, details } = await investigate({ ...params, signal }, usage);
        return { text, details: { ...details, durationMs: performance.now() - started }, usage, isError: false };
    } catch (error) {
        const text = "Error: " + (error instanceof Error ? error.message : String(error));
        return { text, details: { error: true, durationMs: performance.now() - started }, usage, isError: true };
    } finally {
        // A provider can still be waiting for the terminal tool result after its stream has ended.
        controller.abort();
    }
}

function selectAnalyst(ctx: ExtensionContext, config: ExtensionConfig) {
    const agent = loadAgentSpec(config);
    let model = ctx.model;
    let selectedThinkingLevel = agent.thinkingLevel ?? config.thinkingLevel;
    const candidates: SessionAskModelConfig[] = [
        ...config.sessionAskModels,
        ...(agent.model ? [agent.model] : []),
    ];
    for (const candidate of candidates) {
        const registered = ctx.modelRegistry.find(candidate.provider, candidate.id);
        if (!registered || !ctx.modelRegistry.hasConfiguredAuth(registered)) continue;
        model = registered;
        selectedThinkingLevel = candidate.thinkingLevel ?? selectedThinkingLevel;
        break;
    }
    if (!model) throw new Error("No model available for session-ask");
    return { agent, model, selectedThinkingLevel };
}

async function investigate(params: RunSessionAskParams, usage: Usage) {
    const { question, ctx, signal, config } = params;
    if (!question.trim()) throw new Error("Question is required");
    const investigationId = randomUUID();
    const { manager, sessionPath } = await resolveSession(ctx.sessionManager, params.sessionPath, signal);
    const sessionId = manager.getSessionId();
    const parentSession = manager.getHeader()?.parentSession;
    const { agent, model, selectedThinkingLevel } = selectAnalyst(ctx, config);

    const renderedEntries = renderTranscript(manager, params);

    const meta = {
        sessionPath,
        sessionId,
        parentSession,
        scope: params.scope ?? "branch",
        leafId: params.leafId ?? manager.getLeafId(),
        entryCount: renderedEntries.length,
        model: `${model.provider}/${model.id}`,
        thinkingLevel: selectedThinkingLevel,
    };

    const lineageParams = Type.Object({
        maxDepth: Type.Optional(Type.Integer({ description: "Max parent depth", minimum: 1, maximum: 50 })),
    });
    const tools: Tool[] = [
        {
            name: "session_meta",
            description: "Return basic metadata for the loaded session (path/id/count).",
            parameters: Type.Object({}),
        },
        {
            name: "session_lineage",
            description: "List the paths of this session's ancestors, parent first.",
            parameters: lineageParams,
        },
        searchTool,
        analystReadTool,
        windowTool,
        sessionCodeTool,
        answerTool,
    ];

    async function callTool(tc: ToolCall): Promise<string> {
        const input = tc.arguments;
        switch (tc.name) {
            case "session_meta":
                return JSON.stringify(meta);
            case "session_lineage": {
                if (!Check(lineageParams, input)) throw new Error("Invalid session_lineage arguments");
                const parents = sessionPath ? getParentSessionChain(sessionPath, input.maxDepth ?? 50) : [];
                return JSON.stringify({ parents });
            }
            case searchTool.name:
                if (!Check(searchTool.parameters, input)) throw new Error("Invalid session_search arguments");
                return searchEntries(renderedEntries, input, config);
            case analystReadTool.name:
                if (!Check(analystReadTool.parameters, input)) throw new Error("Invalid session_read arguments");
                return readEntry(renderedEntries, input, config.toolResultMaxChars);
            case windowTool.name: {
                if (!Check(windowTool.parameters, input)) throw new Error("Invalid session_window arguments");
                const start = renderedEntries.findIndex(entry => entry.index >= input.startIndex);
                const limit = Math.min(config.maxReadEntries, input.limit);
                return start < 0 ? "No entries in this window." : renderedEntries.slice(start, start + limit).map(formatEntry).join("\n");
            }
            case sessionCodeTool.name:
                if (!Check(sessionCodeTool.parameters, input)) throw new Error("session_code requires JavaScript source in code");
                return runSessionCode(input.code, renderedEntries, config.maxReadEntries, signal);
            case answerTool.name:
                throw new Error("Call session_answer alone after inspecting the evidence.");
            default:
                throw new Error("Unknown session tool: " + tc.name);
        }
    }

    async function toolReply(tc: ToolCall): Promise<ToolResultMessage> {
        const result = { role: "toolResult", toolCallId: tc.id, toolName: tc.name, timestamp: Date.now() } as const;
        try {
            const output = await callTool(tc);
            const { text } = truncateLine(output, config.toolResultMaxChars);
            return { ...result, content: [{ type: "text", text }], isError: false };
        } catch (error) {
            signal?.throwIfAborted();
            const text = error instanceof Error ? error.message : String(error);
            return { ...result, content: [{ type: "text", text }], isError: true };
        }
    }

    const systemPrompt = agent.systemPrompt.trim() + "\n\n" + investigationInstructions;

    const initialUserMessage: Message = {
        role: "user",
        content: [{
            type: "text",
            text: `## Question\n${question}\n\n## Session\n- File: ${sessionPath ?? "(in memory)"}\n- ID: ${sessionId}\n- Scope: ${meta.scope}`,
        }],
        timestamp: Date.now(),
    };

    const messages: Message[] = [initialUserMessage];

    let turns = 0;
    while (turns < config.maxTurns) {
        signal?.throwIfAborted();
        turns += 1;

        const response = await ctx.modelRegistry.streamSimple(model, { systemPrompt, messages, tools }, {
            signal,
            sessionId: investigationId,
            reasoning: selectedThinkingLevel === "off" ? undefined : selectedThinkingLevel,
        }).result();
        addUsage(usage, response.usage);
        signal?.throwIfAborted();
        if (response.stopReason !== "stop" && response.stopReason !== "toolUse") {
            throw new Error(response.errorMessage || `Session analyst stopped: ${response.stopReason}`);
        }

        const toolCalls = response.content.filter((block) => block.type === "toolCall");
        if (toolCalls.length === 0) throw new Error("The analyst stopped without a verified session_answer.");
        messages.push(response);
        if (toolCalls.length === 1 && toolCalls[0].name === answerTool.name) {
            const checked = checkAnswer(toolCalls[0], renderedEntries);
            if ("error" in checked) {
                messages.push({
                    role: "toolResult", toolCallId: toolCalls[0].id, toolName: answerTool.name,
                    content: [{ type: "text", text: checked.error }], isError: true, timestamp: Date.now(),
                });
                continue;
            }
            const heading = `## Session Ask\n\n**Question:** ${question}\n\n**Session:** ${sessionPath ?? sessionId} (${meta.scope})\n\n**Model:** ${meta.model} (thinking=${meta.thinkingLevel})`;
            return {
                text: heading + "\n\n" + formatAnswer(checked, meta.scope === "all"),
                details: { ...meta, turns, ...checked },
            };
        }
        messages.push(...await mapWithConcurrency(toolCalls, config.toolCallConcurrency, toolReply));
    }

    throw new Error("No verified answer after " + config.maxTurns + " analyst turns.");
}

const SESSION_ASK_CUSTOM_TYPE = "session_ask";


export default function sessionAskExtension(pi: ExtensionAPI) {
    const toolRegistrar = createPccCodeModeToolRegistrar(pi);
    const CONFIG = loadConfig();

    // Optionally ensure the agent sees a minimal fork note in the very first response after a fork/resume
    pi.on("before_agent_start", async (event, ctx) => {
        if (!CONFIG.injectForkHintSystemPrompt) return;

        const currentSessionFile = ctx.sessionManager.getSessionFile?.();
        if (!currentSessionFile) return;

        const header = readSessionHeaderFromJsonl(currentSessionFile);
        const parent = header?.parentSession;
        if (!parent) return;

        const parents = getParentSessionChain(currentSessionFile, 50);
        const ancestorCount = parents.length;
        const immediateParent = parents[0];

        // A section rather than a returned systemPrompt, which would replace the whole prompt and drop other extensions' sections.
        event.systemPromptOptions.sections.fork_lineage =
            "# Fork lineage (extension hint)\n" +
            `Ancestors: ${ancestorCount}. ` +
            (immediateParent ? `Parent: ${immediateParent}. ` : "") +
            "Do not guess; call session_lineage({ maxDepth: 50 }) when asked.";
    });

    // Keep session-ask outputs out of the model context by default (this is a user-facing diagnostic)
    pi.on("context", async (event) => {
        const filtered = event.messages.filter((m: any) => !(m?.role === "custom" && m?.customType === SESSION_ASK_CUSTOM_TYPE));
        return filtered.length === event.messages.length ? undefined : { messages: filtered };
    });

    toolRegistrar.register({
        name: "session_lineage",
        label: "Session Lineage",
        description:
            "List parent and ancestor session paths for session_read or session_ask.",
        parameters: Type.Object({
            sessionPath: Type.Optional(Type.String({ description: "Optional explicit path to a .jsonl session file" })),
            maxDepth: Type.Optional(Type.Integer({ description: "Max parent depth", minimum: 1, maximum: 50 })),
        }),

        async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
            const sessionPath = (typeof (params as any)?.sessionPath === "string" && (params as any).sessionPath.trim())
                ? expandHomePath(String((params as any).sessionPath))
                : ctx.sessionManager.getSessionFile();

            if (!sessionPath) {
                return {
                    content: [{ type: "text", text: "Error: no session file available" }],
                    details: { error: true },
                    isError: true,
                };
            }

            if (!sessionPath.endsWith(".jsonl")) {
                return {
                    content: [{ type: "text", text: `Error: invalid sessionPath (expected .jsonl): ${sessionPath}` }],
                    details: { error: true, sessionPath },
                    isError: true,
                };
            }

            if (!fs.existsSync(sessionPath)) {
                return {
                    content: [{ type: "text", text: `Error: session file not found: ${sessionPath}` }],
                    details: { error: true, sessionPath },
                    isError: true,
                };
            }

            const maxDepthRaw = (params as any)?.maxDepth;
            const maxDepth = (typeof maxDepthRaw === "number" && Number.isFinite(maxDepthRaw))
                ? Math.max(1, Math.min(50, Math.floor(maxDepthRaw)))
                : 50;

            const parents = getParentSessionChain(sessionPath, maxDepth);
            const generation = parents.length + 1;

            const lines = [
                `Current: ${sessionPath}`,
                `Parents (maxDepth=${maxDepth}): ${parents.length}`,
                `Generation: ${generation} (1 = root, ${generation} = current)`,
                "",
                "Order: 1 = parent, 2 = grandparent, ...",
                "",
                ...(parents.length > 0 ? parents.map((p, i) => `${i + 1}. ${p}`) : ["(none)"]),
            ];

            return {
                content: [{ type: "text", text: lines.join("\n") }],
                details: { sessionPath, parents },
            };
        },
    }, 'await tools.session_lineage({ maxDepth: 50 })');

    toolRegistrar.register({
        name: "session_read",
        label: "Session Read",
        description: "Read a Pi message by entry ID, including pre-compaction history. For unknown IDs or questions spanning messages, use session_ask.",
        parameters: sessionReadParams,
        async execute(_id, params, signal, _onUpdate, ctx) {
            try {
                const { manager, sessionPath } = await resolveSession(ctx.sessionManager, params.sessionPath, signal);
                const entries = renderTranscript(manager, params, params.entryId);
                const text = readEntry(entries, params, CONFIG.toolResultMaxChars);
                return { content: [{ type: "text", text }], details: { sessionPath, entryId: params.entryId } };
            } catch (error) {
                return {
                    content: [{ type: "text", text: "Error: " + (error instanceof Error ? error.message : String(error)) }],
                    details: { error: true, entryId: params.entryId },
                    isError: true,
                };
            }
        },
    }, 'await tools.session_read({ entryId: "...", sessionPath?, scope?, leafId?, offset?, maxChars? })');

    toolRegistrar.register({
        name: "session_ask",
        label: "Session Ask",
        description: "Delegate a question about Pi session history to an isolated analyst. Returns a cited answer. For a known entry ID, prefer session_read.",
        parameters: Type.Object({
            question: Type.String({ description: "Question to answer about the session" }),
            ...selectionFields,
        }),

        async execute(_toolCallId, params, signal, _onUpdate, ctx) {
            const result = await runSessionAsk({ ...params, ctx, signal, config: CONFIG });
            return {
                content: [{ type: "text", text: result.text }],
                details: { question: params.question, ...result.details },
                usage: result.usage,
                isError: result.isError,
            };
        },
    }, 'await tools.session_ask({ question: "...", sessionPath?, scope?, leafId? })');

    pi.on("session_shutdown", () => toolRegistrar.unregister());

    pi.registerCommand("session-ask", {
        description: "Ask a question about the current session log (agentic session-view + isolated model call)",
        handler: async (args, ctx) => {
            if (!ctx.hasUI) {
                ctx.ui.notify("session-ask requires interactive mode", "error");
                return;
            }

            let parsed;
            try {
                parsed = parseSessionAskArgs(args);
            } catch (error) {
                ctx.ui.notify(error instanceof Error ? error.message : String(error), "warning");
                return;
            }
            if (!parsed.question) {
                ctx.ui.notify(
                    "Usage: /session-ask <question> [--path /path/to/session.jsonl] [--scope branch|compacted|all]",
                    "warning",
                );
                return;
            }

            const result = await ctx.ui.custom<Awaited<ReturnType<typeof runSessionAsk>> | null>((tui, theme, _kb, done) => {
                const loader = new BorderedLoader(tui, theme, "Analyzing session…");
                loader.onAbort = () => done(null);
                runSessionAsk({ ...parsed, ctx, signal: loader.signal, config: CONFIG }).then(done);
                return loader;
            });

            if (result === null) {
                ctx.ui.notify("Cancelled", "info");
                return;
            }

            pi.sendMessage({
                customType: SESSION_ASK_CUSTOM_TYPE,
                content: result.text,
                display: true,
                details: { question: parsed.question, ...result.details, usage: result.usage },
            });
        },
    });
}

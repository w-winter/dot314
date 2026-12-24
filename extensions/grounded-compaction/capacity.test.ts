import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildSessionProjection, convertToLlm, type CompactionEntry } from "@earendil-works/pi-coding-agent";
import { estimateMessageTokens } from "@earendil-works/pi-ai/utils/estimate";

import {
    DEFAULT_SYSTEM_PROMPT,
    buildSummaryUserPrompt,
    estimateInputTokens,
    runGroundedCompaction,
    serializePreparedMessages,
} from "./index.ts";
import {
    createModel,
    createAssistantResponse,
    messageEntry,
    createContext,
    createEvent,
    createTestConfig,
    createDeps,
} from "./test/fixtures.ts";

function splitWithTool(text: string) {
    const history = messageEntry("goal", "user", "Keep this quoted output: [Tool result]: original");
    const result = messageEntry("log", "toolResult", text);
    const prefix = messageEntry("follow-up", "user", "Continue the investigation");
    const kept = messageEntry("kept", "assistant", "Kept reply");
    return createEvent({
        branchEntries: [history, result, prefix, kept],
        preparation: {
            ...createEvent().preparation, firstKeptEntryId: kept.id, isSplitTurn: true,
            messagesToSummarize: [history.message, result.message], turnPrefixMessages: [prefix.message],
        },
    });
}

const overflow = { ...createAssistantResponse("", "error"), errorMessage: "Claude Code returned an error result:\nPrompt is too long" };

describe("grounded-compaction prompt overflow", () => {
    it("routes a dense history to GPT with the full tool result and keeps both requests on that model", async () => {
        const opus = createModel({ provider: "pi-claude", id: "claude-opus-5-5", contextWindow: 1_000_000 });
        const gpt = createModel({ provider: "openai-codex", id: "gpt-6-luna", contextWindow: 1_050_000 });
        const { ctx } = createContext([opus, gpt]);
        const event = splitWithTool("x".repeat(2_724_348) + "END OF LOG");
        const calls: string[] = [];
        const result = await runGroundedCompaction(event, ctx, createDeps({
            loadConfig: async () => createTestConfig({
                largeContextPreset: "large", presets: { large: { model: "openai-codex/gpt-6-luna" } },
            }),
            complete: async (model, context) => {
                calls.push(model.id);
                const prompt = JSON.stringify(context.messages);
                if (prompt.includes("Keep this quoted output")) assert.ok(prompt.includes("END OF LOG"));
                return createAssistantResponse("summary");
            },
        }));
        assert.ok(result && "compaction" in result);
        assert.deepEqual(calls, [gpt.id, gpt.id]);
    });

    it("fits only the oversized span on a pinned model and preserves retention and required reading", async () => {
        const model = createModel({ contextWindow: 20_000 });
        const { ctx, notifications } = createContext([model]);
        const event = splitWithTool("あ".repeat(24_000));
        event.customInstructions = "-p current keep the constraints";
        ctx.sessionManager.getLeafId = () => event.branchEntries.at(-1)!.id;
        ctx.sessionManager.getBranch = () => event.branchEntries;
        const prompts: string[] = [];
        const result = await runGroundedCompaction(event, ctx, createDeps({
            loadConfig: async () => createTestConfig({ verbatimUserMessageTokens: 4000, enforceCompactionMandatoryReading: true }),
            complete: async (_model, context) => {
                const prompt = JSON.stringify(context.messages);
                prompts.push(prompt);
                const path = prompt.includes("Keep this quoted output") ? "/history" : "/prefix";
                return createAssistantResponse('## Grounded retention decisions\n```json\n{"decisions":[]}\n```\nBody\n'
                    + '<grounded-required-reading>\n{"paths":["' + path + '"]}\n</grounded-required-reading>');
            },
        }));
        assert.ok(result && "compaction" in result);
        assert.equal(prompts.length, 2);
        const history = prompts.find((prompt) => prompt.includes("Keep this quoted output: [Tool result]: original"));
        assert.ok(history && history.includes("あ") && history.includes("more characters truncated"));
        assert.ok(Buffer.byteLength(history) < 40_000);
        assert.ok(prompts.every((prompt) => prompt.includes("keep the constraints")));
        assert.deepEqual(result.compaction.details.groundedReading?.paths, ["/history", "/prefix"]);
        assert.match(result.compaction.summary, /Keep this quoted output: \[Tool result\]: original/);
        assert.ok(notifications.some((message) => /history.*tool result/i.test(message)));
    });

    it("retries only the rejected request with less tool text, including when a cap is configured", async () => {
        const { ctx, notifications } = createContext([createModel()]);
        const history: string[] = [];
        let prefixCalls = 0;
        const result = await runGroundedCompaction(splitWithTool("x".repeat(12_000)), ctx, createDeps({
            loadConfig: async () => createTestConfig({ toolResultChars: 8000 }),
            complete: async (_model, context) => {
                const prompt = JSON.stringify(context.messages);
                if (prompt.includes("Continue the investigation")) {
                    prefixCalls++;
                    return createAssistantResponse("Prefix succeeded");
                }
                history.push(prompt);
                return history.length === 1 ? overflow : createAssistantResponse("History succeeded");
            },
        }));
        assert.ok(result && "compaction" in result);
        assert.match(result.compaction.summary, /History succeeded.*Prefix succeeded/s);
        assert.equal(prefixCalls, 1);
        assert.equal(history.length, 2);
        assert.ok(history[0].includes("4000 more characters truncated"));
        assert.ok(history[1].length < history[0].length && history[1].includes("Keep this quoted output"));
        assert.ok(notifications.some((message) => /retry/i.test(message)));
    });

    it("keeps short results intact when truncation notices would make the retry larger", async () => {
        const { ctx } = createContext([createModel()]);
        const event = createEvent();
        const acknowledgements = Array.from({ length: 140 }, (_, i) => messageEntry(`ack-${i}`, "toolResult", "ok").message);
        event.preparation.messagesToSummarize.push(...acknowledgements, messageEntry("log", "toolResult", "x".repeat(4000)).message);
        const prompts: string[] = [];
        const result = await runGroundedCompaction(event, ctx, createDeps({
            complete: async (_model, context) => {
                prompts.push(JSON.stringify(context.messages));
                return prompts.length === 1 ? overflow : createAssistantResponse("summary");
            },
        }));
        assert.ok(result && "compaction" in result);
        assert.equal(prompts[1].split("[Tool result]: ok").length - 1, acknowledgements.length);
        assert.ok(prompts[1].length < prompts[0].length);
    });

    it("stops on repeated overflow or when no tool text can be reduced, and distinguishes other failures", async () => {
        for (const [body, response, code, expectedCalls] of [
            ["x".repeat(4000), overflow, "context-overflow", 2],
            ["", overflow, "context-overflow", 1],
            ["x".repeat(4000), { ...overflow, errorMessage: "Rate limit: too many tokens" }, "summary-failed", 1],
            ["", createAssistantResponse("Brief\n<grounded-required-reading>\n{bad}\n</grounded-required-reading>"), "required-reading-failed", 1],
        ] as const) {
            const { ctx, notifications } = createContext([createModel()]);
            const event = createEvent();
            if (body) event.preparation.messagesToSummarize.push(messageEntry("log", "toolResult", body).message);
            let calls = 0;
            const result = await runGroundedCompaction(event, ctx, createDeps({
                loadConfig: async () => createTestConfig({ enforceCompactionMandatoryReading: true }),
                complete: async () => { calls++; return response; },
            }));
            assert.deepEqual(result, { cancel: true });
            assert.equal(calls, expectedCalls);
            assert.equal(JSON.parse(notifications.at(-1)!).code, code);
        }
    });

    it("cancels without retry or stock compaction when the user aborts an overflowing call", async () => {
        const controller = new AbortController();
        const { ctx, notifications } = createContext([createModel()]);
        const event = createEvent({ signal: controller.signal });
        event.preparation.messagesToSummarize.push(messageEntry("log", "toolResult", "x".repeat(4000)).message);
        let calls = 0;
        const result = await runGroundedCompaction(event, ctx, createDeps({
            complete: async () => { calls++; controller.abort(); return overflow; },
        }));
        assert.deepEqual(result, { cancel: true });
        assert.equal(calls, 1);
        assert.deepEqual(notifications, []);
    });
});

describe("grounded-compaction capacity routing", () => {
    it("requires retention-disabled summaries to fit the continuing model, including exact equality", async () => {
        const writer = createModel({ id: "writer", contextWindow: 200_000, maxTokens: 32_000 });
        const continuing = createModel({ id: "continuing", contextWindow: 20_000 });
        const event = createEvent();
        event.preparation.settings.reserveTokens = 2000;
        const body = "x".repeat(70_000);
        const { ctx } = createContext([continuing, writer], continuing);
        const deps = createDeps({
            loadConfig: async () => createTestConfig({ defaultPreset: "writer", presets: { writer: { model: "anthropic/writer" } } }),
            complete: async () => createAssistantResponse(body),
            resolveReserveTokens: () => event.preparation.settings.reserveTokens,
        });
        assert.deepEqual(await runGroundedCompaction(event, ctx, deps), { cancel: true });
        const draft: CompactionEntry = {
            type: "compaction", id: "prospective", parentId: event.branchEntries.at(-1)!.id,
            timestamp: new Date().toISOString(), summary: body,
            firstKeptEntryId: event.preparation.firstKeptEntryId, tokensBefore: event.preparation.tokensBefore,
        };
        const tokens = convertToLlm(buildSessionProjection([...event.branchEntries, draft]).messages)
            .reduce((sum, message) => sum + estimateMessageTokens(message), 0);
        continuing.contextWindow = tokens + event.preparation.settings.reserveTokens;
        const result = await runGroundedCompaction(event, ctx, deps);
        assert.ok(result && "compaction" in result);
        assert.equal(result.compaction.summary, body);
        continuing.contextWindow -= 1;
        assert.deepEqual(await runGroundedCompaction(event, ctx, deps), { cancel: true });
    });

    it("checks the merged split-turn body against continuation capacity when retention is disabled", async () => {
        const writer = createModel({ id: "writer", contextWindow: 200_000, maxTokens: 32_000 });
        const continuing = createModel({ id: "continuing", contextWindow: 20_000 });
        const base = createEvent();
        const earlier = messageEntry("earlier", "user", "Earlier request");
        const prefix = messageEntry("prefix", "user", "Current request");
        const kept = messageEntry("kept", "assistant", "Kept suffix");
        const event = createEvent({ branchEntries: [earlier, prefix, kept], preparation: {
            ...base.preparation, firstKeptEntryId: kept.id, isSplitTurn: true,
            messagesToSummarize: [earlier.message], turnPrefixMessages: [prefix.message],
            settings: { ...base.preparation.settings, reserveTokens: 2000 },
        } });
        let calls = 0;
        const { ctx } = createContext([continuing, writer], continuing);
        const result = await runGroundedCompaction(event, ctx, createDeps({
            loadConfig: async () => createTestConfig({ defaultPreset: "writer", presets: { writer: { model: "anthropic/writer" } } }),
            complete: async () => { calls++; return createAssistantResponse("x".repeat(35_000)); },
        }));
        assert.equal(calls, 2);
        assert.deepEqual(result, { cancel: true });
        assert.equal(event.preparation.firstKeptEntryId, kept.id);
    });
    it("uses the configured tool-result limit when selecting the capacity route", async () => {
        const baseEvent = createEvent();
        const toolResult = messageEntry("capacity-tool", "toolResult", "x".repeat(4_000));
        const reserveTokens = 50;
        const event = createEvent({
            branchEntries: [toolResult, ...baseEvent.branchEntries.slice(1)],
            preparation: {
                ...baseEvent.preparation,
                messagesToSummarize: [toolResult.message],
                settings: { ...baseEvent.preparation.settings, reserveTokens },
            },
        });
        const cappedPrompt = buildSummaryUserPrompt({
            mode: "history",
            promptContract: "Keep it concise",
            serializedConversation: serializePreparedMessages(event.preparation.messagesToSummarize, 4),
            filesTouchedLedger: { mode: "off" },
        });
        const defaultModel = createModel({
            id: "default",
            contextWindow: estimateInputTokens(`${DEFAULT_SYSTEM_PROMPT}\n\n${cappedPrompt}`, createModel().id) + reserveTokens,
            maxTokens: reserveTokens,
        });
        const largeModel = createModel({
            provider: "openai-codex",
            id: "large",
            contextWindow: 1_000_000,
            maxTokens: 1_000,
        });
        const loadConfigWithLimit = (toolResultChars: number | null) => async () => createTestConfig({
            defaultPreset: "current",
            largeContextPreset: "large",
            toolResultChars,
            presets: { large: { model: "openai-codex/large" } },
        });

        const cappedContext = createContext([defaultModel, largeModel], defaultModel);
        const cappedCalls: string[] = [];
        const cappedResult = await runGroundedCompaction(event, cappedContext.ctx, createDeps({
            complete: async (model) => {
                cappedCalls.push(model.id);
                return createAssistantResponse("capped summary");
            },
            resolveReserveTokens: () => reserveTokens,
            loadConfig: loadConfigWithLimit(4),
        }));

        assert.ok(cappedResult && "compaction" in cappedResult);
        assert.deepEqual(cappedCalls, ["default"]);
        assert.equal(cappedContext.authLookups.includes("openai-codex/large"), false);

        const fullContext = createContext([defaultModel, largeModel], defaultModel);
        const fullCalls: string[] = [];
        const fullResult = await runGroundedCompaction(event, fullContext.ctx, createDeps({
            complete: async (model) => {
                fullCalls.push(model.id);
                return createAssistantResponse("large summary");
            },
            resolveReserveTokens: () => reserveTokens,
            loadConfig: loadConfigWithLimit(null),
        }));

        assert.ok(fullResult && "compaction" in fullResult);
        assert.deepEqual(fullCalls, ["large"]);
        assert.equal(fullContext.authLookups.includes("openai-codex/large"), true);
    });

    it("cancels an oversized ordinary request instead of falling through to Pi compaction", async () => {
        const tooSmallModel = createModel({ contextWindow: 100, maxTokens: 50 });
        const { ctx, notifications } = createContext([tooSmallModel]);
        let completeCalls = 0;

        const result = await runGroundedCompaction(createEvent(), ctx, createDeps({
            complete: async () => {
                completeCalls += 1;
                return createAssistantResponse("must not run");
            },
        }));

        assert.deepEqual(result, { cancel: true });
        assert.equal(completeCalls, 0);
        assert.match(notifications.at(-1) ?? "", /context window|capacity/i);
    });

    it("reroutes an oversized ordinary request before calling the default provider", async () => {
        const fastModel = createModel({
            provider: "openai-codex",
            id: "gpt-5.4-mini",
            contextWindow: 100,
            maxTokens: 50,
        });
        const largeModel = createModel({
            provider: "openai-codex",
            id: "gpt-5.4",
            contextWindow: 10_000,
            maxTokens: 800,
        });
        const continuingModel = createModel({ id: "continuing" });
        const { ctx, notifications, notificationLevels } = createContext([continuingModel, fastModel, largeModel], continuingModel);
        const calledModels: string[] = [];

        const result = await runGroundedCompaction(createEvent(), ctx, createDeps({
            complete: async (model) => {
                calledModels.push(model.id);
                return createAssistantResponse("large summary");
            },
            loadConfig: async () => createTestConfig({
                includeFilesTouched: { inCompactionSummary: "off", inBranchSummary: "off" },
                defaultPreset: "fast",
                largeContextPreset: "large",
                presets: {
                    fast: { model: "openai-codex/gpt-5.4-mini", thinkingLevel: "low" },
                    large: { model: "openai-codex/gpt-5.4", thinkingLevel: "medium" },
                },
            }),
        }));

        assert.deepEqual(calledModels, ["gpt-5.4"]);
        assert.ok(result && "compaction" in result);
        assert.deepEqual(result.compaction.details, {
            model: "openai-codex/gpt-5.4",
            thinkingLevel: "medium",
        });
        assert.match(notifications.at(-1) ?? "", /routing to large/i);
        assert.equal(notificationLevels.at(-1)?.level, "info");
    });

    it("requires the configured large model to have a strictly larger context window", async () => {
        for (const largeContextWindow of [100, 50]) {
            const fastModel = createModel({ id: "fast", contextWindow: 100, maxTokens: 50 });
            const candidateModel = createModel({
                provider: "anthropic",
                id: "large",
                contextWindow: largeContextWindow,
                maxTokens: 10,
            });
            const { ctx, notifications } = createContext([fastModel, candidateModel], fastModel);
            let completeCalls = 0;

            const result = await runGroundedCompaction(createEvent(), ctx, createDeps({
                complete: async () => {
                    completeCalls += 1;
                    return createAssistantResponse("must not run");
                },
                loadConfig: async () => createTestConfig({
                    includeFilesTouched: { inCompactionSummary: "off", inBranchSummary: "off" },
                    defaultPreset: "current",
                    largeContextPreset: "large",
                    presets: { large: { model: "anthropic/large" } },
                }),
            }));

            assert.deepEqual(result, { cancel: true });
            assert.equal(completeCalls, 0);
            assert.match(notifications.at(-1) ?? "", /strictly larger context window/i);
        }
    });

    it("uses one large-context model for every split-turn summary call", async () => {
        const fastModel = createModel({ id: "fast", contextWindow: 500, maxTokens: 50 });
        const largeModel = createModel({ id: "large", contextWindow: 10_000, maxTokens: 500 });
        const continuingModel = createModel({ id: "continuing" });
        const { ctx } = createContext([continuingModel, fastModel, largeModel], continuingModel);
        const oldUser = messageEntry("old-user", "user", "Short prior turn");
        const currentUser = messageEntry("current-user", "user", "x".repeat(2_000));
        const keptAssistant = messageEntry("kept-assistant", "assistant", "Kept suffix");
        const baseEvent = createEvent();
        const calledModels: string[] = [];
        const capturedBudgets: Array<number | undefined> = [];
        const event = createEvent({
            branchEntries: [oldUser, currentUser, keptAssistant],
            preparation: {
                ...baseEvent.preparation,
                firstKeptEntryId: keptAssistant.id,
                messagesToSummarize: [oldUser.message],
                turnPrefixMessages: [currentUser.message],
                isSplitTurn: true,
            },
        });

        const result = await runGroundedCompaction(event, ctx, createDeps({
            complete: async (model, _context, options) => {
                calledModels.push(model.id);
                assert.ok(options);
                capturedBudgets.push(options.maxTokens);
                return createAssistantResponse(model.id === "large" ? "large summary" : "unexpected summary");
            },
            loadConfig: async () => createTestConfig({
                includeFilesTouched: { inCompactionSummary: "off", inBranchSummary: "off" },
                defaultPreset: "fast",
                largeContextPreset: "large",
                presets: { fast: { model: "anthropic/fast" }, large: { model: "anthropic/large" } },
            }),
        }));

        assert.ok(result && "compaction" in result);
        assert.deepEqual(calledModels, ["large", "large"]);
        assert.deepEqual(capturedBudgets, [500, 500]);
        assert.equal(result.compaction.details.model, "anthropic/large");
    });

    it("preflights every split-turn request before starting provider work", async () => {
        const model = createModel({ contextWindow: 500, maxTokens: 50 });
        const { ctx } = createContext([model]);
        const oldUser = messageEntry("old-user", "user", "Short prior turn");
        const currentUser = messageEntry("current-user", "user", "x".repeat(20_000));
        const keptAssistant = messageEntry("kept-assistant", "assistant", "Kept suffix");
        const baseEvent = createEvent();
        let completeCalls = 0;
        const event = createEvent({
            branchEntries: [oldUser, currentUser, keptAssistant],
            preparation: {
                ...baseEvent.preparation,
                firstKeptEntryId: keptAssistant.id,
                messagesToSummarize: [oldUser.message],
                turnPrefixMessages: [currentUser.message],
                isSplitTurn: true,
            },
        });

        const result = await runGroundedCompaction(event, ctx, createDeps({
            complete: async () => {
                completeCalls += 1;
                return createAssistantResponse("must not run");
            },
        }));

        assert.deepEqual(result, { cancel: true });
        assert.equal(completeCalls, 0);
    });

    it("keeps explicit presets authoritative instead of using largeContextPreset", async () => {
        const fastModel = createModel({
            provider: "openai-codex",
            id: "gpt-5.4-mini",
            contextWindow: 100,
            maxTokens: 50,
        });
        const largeModel = createModel({
            provider: "openai-codex",
            id: "gpt-5.4",
            contextWindow: 10_000,
            maxTokens: 800,
        });
        const { ctx } = createContext([fastModel, largeModel], fastModel);
        let completeCalls = 0;

        const result = await runGroundedCompaction(
            createEvent({ customInstructions: "-p fast" }),
            ctx,
            createDeps({
                complete: async () => {
                    completeCalls += 1;
                    return createAssistantResponse("must not run");
                },
                loadConfig: async () => createTestConfig({
                    includeFilesTouched: { inCompactionSummary: "off", inBranchSummary: "off" },
                    defaultPreset: "fast",
                    largeContextPreset: "large",
                    presets: {
                        fast: { model: "openai-codex/gpt-5.4-mini" },
                        large: { model: "openai-codex/gpt-5.4" },
                    },
                }),
            }),
        );

        assert.deepEqual(result, { cancel: true });
        assert.equal(completeCalls, 0);
    });

    it("does not use largeContextPreset after a non-capacity provider failure", async () => {
        const defaultModel = createModel({ id: "default" });
        const largeModel = createModel({ provider: "anthropic", id: "large", contextWindow: 1_000_000 });
        const { ctx, authLookups } = createContext([defaultModel, largeModel], defaultModel);
        const calledModels: string[] = [];

        const result = await runGroundedCompaction(createEvent(), ctx, createDeps({
            complete: async (model) => {
                calledModels.push(model.id);
                return createAssistantResponse("", "error");
            },
            loadConfig: async () => createTestConfig({
                includeFilesTouched: { inCompactionSummary: "off", inBranchSummary: "off" },
                defaultPreset: "current",
                largeContextPreset: "large",
                presets: { large: { model: "anthropic/large" } },
            }),
        }));

        assert.equal(result, undefined);
        assert.deepEqual(calledModels, ["default"]);
        assert.equal(authLookups.includes("anthropic/large"), false);
    });

    it("reserves and requests model maxTokens when it is smaller than reserveTokens", async () => {
        const model = createModel({ maxTokens: 125 });
        const { ctx } = createContext([model]);
        let capturedMaxTokens: number | undefined;

        const result = await runGroundedCompaction(createEvent(), ctx, createDeps({
            complete: async (_model, _context, options) => {
                assert.ok(options);
                capturedMaxTokens = options.maxTokens;
                return createAssistantResponse("summary");
            },
        }));

        assert.ok(result && "compaction" in result);
        assert.equal(capturedMaxTokens, 125);
    });

    it("accepts a summary request at exact context-window equality", async () => {
        const event = createEvent();
        const maxTokens = 125;
        const userPrompt = buildSummaryUserPrompt({
            mode: "history",
            promptContract: "Keep it concise",
            serializedConversation: serializePreparedMessages(event.preparation.messagesToSummarize),
            filesTouchedLedger: { mode: "off" },
        });
        const estimatedInputTokens = estimateInputTokens(`${DEFAULT_SYSTEM_PROMPT}\n\n${userPrompt}`, createModel().id);
        const model = createModel({ id: "exact-writer", contextWindow: estimatedInputTokens + maxTokens, maxTokens });
        const continuingModel = createModel({ id: "continuing" });
        const { ctx } = createContext([continuingModel, model], continuingModel);
        let completeCalls = 0;

        const result = await runGroundedCompaction(event, ctx, createDeps({
            loadConfig: async () => createTestConfig({ defaultPreset: "exact", presets: { exact: { model: "anthropic/exact-writer" } } }),
            complete: async () => {
                completeCalls += 1;
                return createAssistantResponse("summary");
            },
        }));

        assert.ok(result && "compaction" in result);
        assert.equal(completeCalls, 1);
    });

    it("rejects invalid model capacity limits before provider execution", async () => {
        for (const overrides of [
            { contextWindow: 0 },
            { contextWindow: -1 },
            { contextWindow: Number.NaN },
            { contextWindow: Number.POSITIVE_INFINITY },
            { maxTokens: 0 },
            { maxTokens: -1 },
            { maxTokens: Number.NaN },
            { maxTokens: Number.POSITIVE_INFINITY },
        ]) {
            const model = createModel(overrides);
            const { ctx } = createContext([model]);
            let completeCalls = 0;
            const result = await runGroundedCompaction(createEvent(), ctx, createDeps({
                complete: async () => {
                    completeCalls += 1;
                    return createAssistantResponse("must not run");
                },
            }));

            assert.deepEqual(result, { cancel: true });
            assert.equal(completeCalls, 0);
        }
    });

    it("separates output allowance from preflight headroom", async () => {
        const event = createEvent();
        const reserveTokens = event.preparation.settings.reserveTokens;
        const userPrompt = buildSummaryUserPrompt({
            mode: "history",
            promptContract: "Keep it concise",
            serializedConversation: serializePreparedMessages(event.preparation.messagesToSummarize),
            filesTouchedLedger: { mode: "off" },
        });
        const estimatedInputTokens = estimateInputTokens(`${DEFAULT_SYSTEM_PROMPT}\n\n${userPrompt}`, createModel().id);
        // Fits with reserveTokens of headroom, but not with the model's whole output limit
        const model = createModel({ contextWindow: estimatedInputTokens + reserveTokens, maxTokens: 5_000 });
        const { ctx } = createContext([model]);
        let capturedMaxTokens: number | undefined;

        const result = await runGroundedCompaction(event, ctx, createDeps({
            complete: async (_model, _context, options) => {
                assert.ok(options);
                capturedMaxTokens = options.maxTokens;
                return createAssistantResponse("summary");
            },
        }));

        assert.ok(result && "compaction" in result);
        assert.equal(capturedMaxTokens, 5_000);
    });

    it("counts the whole assembled prompt, not just the serialized conversation", async () => {
        const baseEvent = createEvent();
        const conversationOnly = buildSummaryUserPrompt({
            mode: "history",
            promptContract: "Keep it concise",
            serializedConversation: serializePreparedMessages(baseEvent.preparation.messagesToSummarize),
            filesTouchedLedger: { mode: "off" },
        });
        const maxTokens = 50;
        const model = createModel({
            contextWindow: estimateInputTokens(`${DEFAULT_SYSTEM_PROMPT}\n\n${conversationOnly}`, createModel().id) + maxTokens + 100,
            maxTokens,
        });
        const { ctx } = createContext([model]);
        let completeCalls = 0;
        const event = createEvent({
            preparation: { ...baseEvent.preparation, previousSummary: "p".repeat(20_000) },
        });

        const result = await runGroundedCompaction(event, ctx, createDeps({
            complete: async () => {
                completeCalls += 1;
                return createAssistantResponse("must not run");
            },
        }));

        assert.deepEqual(result, { cancel: true });
        assert.equal(completeCalls, 0);
    });

    it("never resolves largeContextPreset for invalid capacity limits", async () => {
        const brokenModel = createModel({ id: "broken", contextWindow: 0 });
        const largeModel = createModel({ id: "large", contextWindow: 1_000_000 });
        const { ctx, authLookups } = createContext([brokenModel, largeModel], brokenModel);
        let completeCalls = 0;

        const result = await runGroundedCompaction(createEvent(), ctx, createDeps({
            complete: async () => {
                completeCalls += 1;
                return createAssistantResponse("must not run");
            },
            loadConfig: async () => createTestConfig({
                includeFilesTouched: { inCompactionSummary: "off", inBranchSummary: "off" },
                defaultPreset: "current",
                largeContextPreset: "large",
                presets: { large: { model: "anthropic/large" } },
            }),
        }));

        assert.deepEqual(result, { cancel: true });
        assert.equal(completeCalls, 0);
        assert.equal(authLookups.includes("anthropic/large"), false);
    });

    it("starts no provider call when the large candidate cannot fit every split-turn request", async () => {
        const fastModel = createModel({ id: "fast", contextWindow: 100, maxTokens: 50 });
        const largeModel = createModel({ id: "large", contextWindow: 3_000, maxTokens: 50 });
        const { ctx, authLookups } = createContext([fastModel, largeModel], fastModel);
        const oldUser = messageEntry("old-user", "user", "Short prior turn");
        const currentUser = messageEntry("current-user", "user", "x".repeat(20_000));
        const keptAssistant = messageEntry("kept-assistant", "assistant", "Kept suffix");
        const baseEvent = createEvent();
        let completeCalls = 0;
        const event = createEvent({
            branchEntries: [oldUser, currentUser, keptAssistant],
            preparation: {
                ...baseEvent.preparation,
                firstKeptEntryId: keptAssistant.id,
                messagesToSummarize: [oldUser.message],
                turnPrefixMessages: [currentUser.message],
                isSplitTurn: true,
            },
        });

        const result = await runGroundedCompaction(event, ctx, createDeps({
            complete: async () => {
                completeCalls += 1;
                return createAssistantResponse("must not run");
            },
            loadConfig: async () => createTestConfig({
                includeFilesTouched: { inCompactionSummary: "off", inBranchSummary: "off" },
                defaultPreset: "current",
                largeContextPreset: "large",
                presets: { large: { model: "anthropic/large" } },
            }),
        }));

        assert.deepEqual(result, { cancel: true });
        assert.equal(completeCalls, 0);
        assert.equal(authLookups.includes("anthropic/large"), true);
    });

    it("cancels when the large candidate cannot authenticate", async () => {
        const fastModel = createModel({ id: "fast", contextWindow: 100, maxTokens: 50 });
        const largeModel = createModel({ provider: "anthropic", id: "large", contextWindow: 1_000_000 });
        const { ctx } = createContext([fastModel, largeModel], fastModel, new Set(["anthropic/large"]));
        let completeCalls = 0;

        const result = await runGroundedCompaction(createEvent(), ctx, createDeps({
            complete: async () => {
                completeCalls += 1;
                return createAssistantResponse("must not run");
            },
            loadConfig: async () => createTestConfig({
                includeFilesTouched: { inCompactionSummary: "off", inBranchSummary: "off" },
                defaultPreset: "current",
                largeContextPreset: "large",
                presets: { large: { model: "anthropic/large" } },
            }),
        }));

        assert.deepEqual(result, { cancel: true });
        assert.equal(completeCalls, 0);
    });

    it("cancels instead of stock fallback when the rerouted model fails", async () => {
        const fastModel = createModel({ id: "fast", contextWindow: 100, maxTokens: 50 });
        const largeModel = createModel({ provider: "anthropic", id: "large", contextWindow: 1_000_000 });
        const { ctx } = createContext([fastModel, largeModel], fastModel);

        const result = await runGroundedCompaction(createEvent(), ctx, createDeps({
            complete: async () => createAssistantResponse("", "error"),
            loadConfig: async () => createTestConfig({
                includeFilesTouched: { inCompactionSummary: "off", inBranchSummary: "off" },
                defaultPreset: "current",
                largeContextPreset: "large",
                presets: { large: { model: "anthropic/large" } },
            }),
        }));

        assert.deepEqual(result, { cancel: true });
    });

    it("never resolves largeContextPreset for explicit or malformed directives", async () => {
        for (const customInstructions of ["-p current", "--preset"]) {
            const fastModel = createModel({ id: "fast", contextWindow: 100, maxTokens: 50 });
            const largeModel = createModel({ provider: "anthropic", id: "large", contextWindow: 1_000_000 });
            const { ctx, authLookups } = createContext([fastModel, largeModel], fastModel);
            let completeCalls = 0;

            const result = await runGroundedCompaction(
                createEvent({ customInstructions }),
                ctx,
                createDeps({
                    complete: async () => {
                        completeCalls += 1;
                        return createAssistantResponse("must not run");
                    },
                    loadConfig: async () => createTestConfig({
                        includeFilesTouched: { inCompactionSummary: "off", inBranchSummary: "off" },
                        defaultPreset: "current",
                        largeContextPreset: "large",
                        presets: { large: { model: "anthropic/large" } },
                    }),
                }),
            );

            assert.deepEqual(result, { cancel: true });
            assert.equal(completeCalls, 0);
            assert.equal(authLookups.includes("anthropic/large"), false);
        }
    });
});

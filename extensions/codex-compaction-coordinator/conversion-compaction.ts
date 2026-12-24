import { createRequire } from "node:module";
import { join } from "node:path";

import {
    getAgentDir,
    type CompactionEntry,
    type ExtensionAPI,
    type ExtensionContext,
    type SessionBeforeCompactEvent,
    type SessionBeforeCompactResult,
    type SessionEntry,
} from "@earendil-works/pi-coding-agent";

type ProviderConfig = { compaction: { method: "pi" | "v2" | "both" } };
type Preparation = (event: SessionBeforeCompactEvent, ctx: ExtensionContext) => Promise<SessionBeforeCompactResult | void>;

export function isCanonicalCodexModel(model: { provider: string; api: string } | undefined): boolean {
    return model?.provider === "openai-codex" && model.api === "openai-codex-responses";
}

export interface ConversionCompaction {
    /** Cancels aborted attempts and method changes before summarization. */
    prepare: Preparation;
    /** Selects native summaries or encrypted-checkpoint conversion. Throws if the startup method changed. */
    delegates(event: SessionBeforeCompactEvent, ctx: ExtensionContext): boolean;
    dispose(): void;
}

/** Returns the loaded Codex provider extension's startup compaction policy, or undefined when it is absent. */
export function loadConversionCompaction(pi: ExtensionAPI, ctx: ExtensionContext): ConversionCompaction | undefined {
    const command = pi.getCommands().find(({ sourceInfo }) =>
        /^npm:@howaboua\/pi-codex-provider(?:@|$)/.test(sourceInfo.source));
    if (!command) return undefined;

    // Resolve helpers from the same package version as the loaded extension.
    const requireProvider = createRequire(command.sourceInfo.path);
    const configStore: {
        readEffectiveProviderConfig(options: {
            cwd: string; projectTrusted: boolean; globalConfigPath: string;
            activatingModel: ExtensionContext["model"];
        }): ProviderConfig;
    } = requireProvider("./adapter/activation/config-store.js");
    const policy: {
        resolveProviderPolicy(context: Pick<ExtensionContext, "model">, config: ProviderConfig): {
            nativeCompaction: boolean; nativeReplay: boolean;
        };
    } = requireProvider("./adapter/provider-policy.js");
    const checkpoints: {
        resolveLatestNativeCompactionEntry(entries: readonly SessionEntry[]):
            | { ok: true; entry: CompactionEntry }
            | { ok: false };
    } = requireProvider("./adapter/compaction/details-store.js");
    const summaries: {
        hasPortableNativeCompactionSummary(entry: CompactionEntry): boolean;
    } = requireProvider("./adapter/compaction/types.js");
    const preparation: {
        registerCompactionPreparation(api: ExtensionAPI, handler: Preparation, options?: { afterPolicies: boolean }): {
            prepare: Preparation; dispose(): void;
        };
    } = requireProvider("./compaction.js");

    const readConfig = (context: ExtensionContext) => configStore.readEffectiveProviderConfig({
        cwd: context.cwd,
        projectTrusted: context.isProjectTrusted(),
        globalConfigPath: join(getAgentDir(), "pi-codex-provider.json"),
        activatingModel: context.model,
    });
    const config = readConfig(ctx);
    const assertMethodUnchanged = (context: ExtensionContext) => {
        if (readConfig(context).compaction.method !== config.compaction.method) {
            throw new Error("The Codex compaction method changed. Run /reload before compacting.");
        }
    };
    const registered = preparation.registerCompactionPreparation(pi, async (event, context) => {
        if (event.signal.aborted) return { cancel: true };
        try {
            assertMethodUnchanged(context);
        } catch (error) {
            if (context.hasUI) context.ui.notify(error instanceof Error ? error.message : String(error), "error");
            return { cancel: true };
        }
    });

    // A wrapped Codex transport can request a second Pi summary. Share the same result with both hooks.
    pi.events.emit("codex-compaction-coordinator:share-grounded", (compact: Preparation): Preparation => {
        const shared = preparation.registerCompactionPreparation(pi, async (event, context) => {
            if (isCanonicalCodexModel(context.model)) return compact(event, context);
        }, { afterPolicies: true });
        pi.on("session_shutdown", shared.dispose);
        return (event, context) => isCanonicalCodexModel(context.model)
            ? shared.prepare(event, context)
            : compact(event, context);
    });

    return {
        ...registered,
        delegates(event, context) {
            assertMethodUnchanged(context);
            const plan = policy.resolveProviderPolicy(context, config);
            if (plan.nativeCompaction) return true;
            if (!plan.nativeReplay) return false;
            const latest = checkpoints.resolveLatestNativeCompactionEntry(event.branchEntries);
            return latest.ok && !summaries.hasPortableNativeCompactionSummary(latest.entry);
        },
    };
}

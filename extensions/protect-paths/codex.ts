import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import {
    getAgentDir, type ExtensionAPI, type ExtensionContext, type ExtensionEvent, type ExtensionFactory, type ExtensionHandler,
    type ToolCallEvent, type ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Assert } from "typebox/value";

import { CommandArgumentsSchema, PatchArgumentsSchema } from "../_shared/files-touched-contract.ts";
import protectPaths from "./index.ts";

type Guard = ExtensionHandler<ToolCallEvent, ToolCallEventResult>;
type Registration = ["tool_call", Guard] | [Exclude<ExtensionEvent["type"], "tool_call">, unknown];
type Subscribe = (...args: Registration) => () => void;
type PatchParser = { parsePatch(input: string): { actions: { path: string; movePath?: string }[] } };
const manifestSchema = Type.Object({
    name: Type.Literal("@aliou/pi-guardrails"),
    pi: Type.Object({ extensions: Type.Array(Type.String()) }),
});
const mediaSchema = Type.Object({ path: Type.String() });

function patchPaths(source: string, input: string) {
    // Use the parser that executes this patch, including moves and multi-file patches.
    const parser: PatchParser = createRequire(source)("./shared/patch/parser.js");
    const paths = new Set<string>();
    for (const action of parser.parsePatch(input).actions) {
        paths.add(action.path);
        if (action.movePath !== undefined) paths.add(action.movePath);
    }
    return paths;
}

export default async function codexGuards(pi: ExtensionAPI) {
    const guards = new Map<Guard, string>();
    const root = join(getAgentDir(), "extensions/pi-guardrails");

    // Keep the original handlers and their session grants. Only these guards see the equivalent Pi calls.
    function guardApi(entry: string): ExtensionAPI {
        const on = new Proxy<ExtensionAPI["on"]>(pi.on, {
            apply(register: Subscribe, _receiver, args: Registration) {
                const unsubscribe = register(...args);
                const [event, handler] = args;
                if (event !== "tool_call") return unsubscribe;
                guards.set(handler, entry);
                return () => {
                    guards.delete(handler);
                    unsubscribe();
                };
            },
        });
        return { ...pi, on };
    }

    const manifest: unknown = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    Assert(manifestSchema, manifest);
    for (const entry of manifest.pi.extensions) {
        const { default: load }: { default: ExtensionFactory } = await import(join(root, entry));
        await load(guardApi(entry));
    }
    protectPaths(guardApi("protect-paths"));

    // A shell's workdir changes how paths resolve, not which directory the user trusted.
    async function checkWorkdir(guard: Guard, entry: string, event: ToolCallEvent, ctx: ExtensionContext, cwd: string) {
        if (entry === "./extensions/path-access/index.ts") {
            const { targetsForTool }: {
                targetsForTool(name: string, input: ToolCallEvent["input"], cwd: string): Promise<string[]>;
            } = await import(join(root, "extensions/path-access/targets.ts"));
            for (const path of await targetsForTool(event.toolName, event.input, cwd)) {
                const denied = await guard({ ...event, toolName: "read", input: { path } }, ctx);
                if (denied?.block) return denied;
            }
            return;
        }
        if (entry === "./extensions/guardrails/index.ts") {
            const { extractTargets }: {
                extractTargets(event: ToolCallEvent, cwd: string, policies: { patterns: { test(): boolean }[] }[]):
                    Promise<{ path: string; unresolved: boolean }[]>;
            } = await import(join(root, "extensions/guardrails/targets.ts"));
            // Match workspace-relative policies before the shell check handles expansions in its own directory.
            const targets = await extractTargets(event, cwd, [{ patterns: [{ test: () => true }] }]);
            for (const target of targets) {
                if (target.unresolved) continue;
                const path = resolve(cwd, target.path);
                const denied = await guard({ ...event, toolName: "write", input: { path } }, ctx);
                if (denied?.block) return denied;
            }
        }
        return guard(event, { ...ctx, cwd });
    }

    async function check(event: ToolCallEvent, ctx: ExtensionContext, cwd = ctx.cwd) {
        for (const [guard, entry] of guards) {
            const result = cwd === ctx.cwd
                ? await guard(event, ctx)
                : await checkWorkdir(guard, entry, event, ctx, cwd);
            if (result?.block) return result;
        }
    }

    pi.on("tool_call", async (event, ctx) => {
        const { toolName, input } = event;
        if (toolName !== "exec_command" && toolName !== "view_media" && toolName !== "apply_patch") return;
        const tool = pi.getAllTools().find((tool) => tool.name === toolName);
        if (!tool || !/^npm:@howaboua\/pi-codex-conversion(?:@|$)/.test(tool.sourceInfo.source)) return;

        if (toolName === "view_media") {
            Assert(mediaSchema, input);
            return check({ ...event, toolName: "read", input: { path: resolve(ctx.cwd, input.path) } }, ctx);
        }
        if (toolName === "exec_command") {
            Assert(CommandArgumentsSchema, input);
            const cwd = resolve(ctx.cwd, input.workdir ?? ".");
            if (cwd !== ctx.cwd) {
                const denied = await check({ ...event, toolName: "ls", input: { path: cwd } }, ctx);
                if (denied) return denied;
            }
            return check({ ...event, toolName: "bash", input: { command: input.cmd } }, ctx, cwd);
        }

        Assert(PatchArgumentsSchema, input);
        for (const path of patchPaths(tool.sourceInfo.path, input.input)) {
            const denied = await check({ ...event, toolName: "write", input: { path: resolve(ctx.cwd, path) } }, ctx);
            if (denied) return denied;
        }
    });
}

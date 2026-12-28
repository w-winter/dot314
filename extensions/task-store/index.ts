/**
 * Local SQLite task store for active and deferred work, linked to originating sessions, files, and external references.
 *
 * The operator uses /tasks. Agents use the tasks tool. Both share one SQLite file in Pi's agent directory.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";

import { getAgentDir, type ExtensionAPI, type ExtensionCommandContext, type ExtensionContext } from "@earendil-works/pi-coding-agent";

import { Browser, splitText } from "./picker.ts";
import { TaskStoreError, type Origin } from "./records.ts";
import { resolvePath } from "./sources.ts";
import { Store, writeExport } from "./store.ts";
import { describePinnedWork, runTasks, tasksDescription, tasksOutput, tasksParameters } from "./tasks-tool.ts";
import { launch, parseLauncher, startWebEditor, type WebEditor } from "./web.ts";

const USAGE = "Usage: /tasks [find <text> | add <title> | web [orca | glimpse | stop] | export <path>]";

function captureOrigin({ sessionManager }: ExtensionContext): Origin {
    return {
        sessionId: sessionManager.getSessionId(),
        sessionPath: sessionManager.getSessionFile() ?? null,
        capturePoint: sessionManager.getLeafId(),
    };
}

export default function taskStoreExtension(pi: ExtensionAPI) {
    const databasePath = join(getAgentDir(), "tasks.sqlite");
    let store: Store | undefined;
    let editor: Promise<WebEditor> | undefined;
    const openStore = () => store ??= new Store(databasePath);

    async function closeEditor(): Promise<boolean> {
        const closing = editor;
        editor = undefined;
        await (await closing)?.close();
        return closing !== undefined;
    }

    async function openEditor(target: string, ctx: ExtensionCommandContext): Promise<void> {
        if (target === "stop") {
            ctx.ui.notify(await closeEditor() ? "Closed the task editor" : "The task editor is not open", "info");
            return;
        }
        const launcher = parseLauncher(target);
        if (!launcher) {
            ctx.ui.notify(USAGE, "warning");
            return;
        }
        editor ??= startWebEditor({
            store: openStore, origin: () => captureOrigin(ctx), cwd: ctx.cwd,
            reportFailure: message => ctx.ui.notify(message, "error"),
        });
        let url: string;
        try {
            ({ url } = await editor);
        } catch (error) {
            editor = undefined;
            throw error;
        }
        await launch(pi, launcher, url, ctx.cwd);
        ctx.ui.notify("Opened the task editor. Close it with /tasks web stop", "info");
    }

    async function runCommand(args: string, ctx: ExtensionCommandContext): Promise<void> {
        const [, verb = "", rest = ""] = /^\s*(\S*)\s*([^]*)$/.exec(args) ?? [];
        const text = rest.trim();
        if (verb === "web") return openEditor(text, ctx);
        if (verb === "" || verb === "find") {
            if (ctx.mode === "tui") return new Browser(ctx, openStore()).run(text);
            ctx.ui.notify("The task list needs Pi's terminal interface", "error");
        } else if (verb === "add" && text) {
            const { id, title } = openStore().create(splitText(text), captureOrigin(ctx), ctx.cwd);
            ctx.ui.notify(`Saved ${id}: ${title}. Browse tasks with /tasks`, "info");
        } else if (verb === "export" && text) {
            const path = resolvePath(ctx.cwd, text);
            writeExport(path, openStore().exportJson());
            ctx.ui.notify(`Exported all tasks to ${path}`, "info");
        } else {
            ctx.ui.notify(USAGE, "warning");
        }
    }

    pi.on("before_agent_start", (event, ctx) => {
        if (!store && !existsSync(databasePath)) return;
        const work = openStore().pinnedWork(ctx.sessionManager.getSessionId());
        if (work.length) event.systemPromptOptions.sections.tasks = describePinnedWork(work);
    });

    pi.on("session_shutdown", async () => {
        await closeEditor();
        store?.close();
        store = undefined;
    });

    pi.registerTool({
        name: "tasks",
        label: "Tasks",
        description: tasksDescription,
        parameters: tasksParameters,
        outputSchema: tasksOutput,
        async execute(_id, params, signal, _onUpdate, ctx) {
            signal?.throwIfAborted();
            const { text, output, failed } = runTasks(openStore(), params, captureOrigin(ctx), ctx.cwd);
            return { content: [{ type: "text", text }], structuredContent: output, details: undefined, isError: failed };
        },
    });

    pi.registerCommand("tasks", {
        description: "Local task store. " + USAGE,
        handler: async (args, ctx) => {
            try {
                await runCommand(args, ctx);
            } catch (error) {
                if (!(error instanceof TaskStoreError)) throw error;
                ctx.ui.notify(error.message, "error");
            }
        },
    });
}

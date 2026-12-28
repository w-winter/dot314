import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { discoverAndLoadExtensions, initTheme, SessionManager } from "@earendil-works/pi-coding-agent";
import { CURSOR_MARKER, getKeybindings, visibleWidth } from "@earendil-works/pi-tui";

const extension = fileURLToPath(new URL("../index.ts", import.meta.url));
const theme = { fg: (_color, text) => text, bold: text => text };
const WIDTH = 72;
const FAKE_CURSOR_MARKERS = /\x1b_pi:\/?fc\x07/g;
initTheme("dark");

export const keys = { enter: "\r", escape: "\x1b", tab: "\t", down: "\x1b[B", pageDown: "\x1b[6~" };

/** A temporary Pi profile. Each `connect` behaves like a separate Pi process with its own session. */
export function createProfile(t) {
    const home = mkdtempSync(join(tmpdir(), "task-store-profile-"));
    const agentDir = join(home, "agent");
    const bin = join(home, "bin");
    const launchLog = join(home, "launches");
    for (const dir of [agentDir, bin]) mkdirSync(dir);
    // The stubs are the whole PATH, so a test can never open a real browser or window.
    const stub = (command, script) => writeFileSync(join(bin, command), "#!/bin/sh\n" + script + "\n", { mode: 0o755 });
    for (const command of ["open", "xdg-open", "orca"]) {
        stub(command, `for arg; do printf '%s\\t' "$arg"; done >> '${launchLog}'; echo >> '${launchLog}'`);
    }
    stub("npm", `echo '${join(home, "global")}'`);
    const previous = { PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR, PATH: process.env.PATH };
    Object.assign(process.env, { PI_CODING_AGENT_DIR: agentDir, PATH: bin });
    const connections = [];
    t.after(async () => {
        for (const connection of connections) await connection.shutdown();
        for (const [name, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
        rmSync(home, { recursive: true, force: true });
    });

    async function connect({ saved = true, cwd = home } = {}) {
        const { extensions: [loaded], errors } = await discoverAndLoadExtensions([extension], cwd, agentDir);
        assert.deepEqual(errors, []);
        const sessionManager = saved ? SessionManager.create(cwd, join(home, "sessions")) : SessionManager.inMemory(cwd);
        const ui = new FakeTerminal();
        const ctx = { cwd, mode: "tui", hasUI: true, sessionManager, ui };
        const emit = async (name, event) => {
            for (const handler of loaded.handlers.get(name) ?? []) await handler(event, ctx);
        };
        const connection = {
            ctx, ui, sessionManager,
            sessionId: sessionManager.getSessionId(),
            say: content => sessionManager.appendMessage({ role: "user", content, timestamp: Date.now() }),
            /** Write the session file even for an empty session. */
            save() {
                const file = sessionManager.getSessionFile();
                mkdirSync(sessionManager.getSessionDir(), { recursive: true });
                writeFileSync(file, [sessionManager.getHeader(), ...sessionManager.getEntries()].map(e => JSON.stringify(e)).join("\n") + "\n");
                return file;
            },
            tool: loaded.tools.get("tasks")?.definition,
            /** Pi reports a thrown error to the model as a failed result with its message. */
            tasks: params => loaded.tools.get("tasks").definition.execute("call", params, undefined, undefined, ctx)
                .catch(error => ({ content: [{ type: "text", text: error.message }], isError: true })),
            async command(args, steps = []) {
                ui.steps = [...steps];
                await loaded.commands.get("tasks").handler(args, ctx);
                assert.deepEqual(ui.steps, [], "unused terminal steps");
            },
            async prompt() {
                const event = { systemPromptOptions: { sections: {} } };
                await emit("before_agent_start", event);
                return event.systemPromptOptions.sections;
            },
            shutdown: () => emit("session_shutdown", { type: "session_shutdown", reason: "quit" }),
        };
        connections.push(connection);
        return connection;
    }
    /** Arguments of each launcher call so far. */
    const launches = () => existsSync(launchLog)
        ? readFileSync(launchLog, "utf8").split("\n").slice(0, -1).map(line => line.split("\t").slice(0, -1))
        : [];
    return { home, agentDir, connect, launches, stub };
}

/** Answers each dialog with the next scripted step and records everything the operator would see. */
class FakeTerminal {
    steps = [];
    notices = [];
    screens = [];
    dialogs = [];
    editorText = "";

    constructor() {
        // Each step is a function that receives what the dialog shows and returns the operator's answer.
        for (const kind of ["confirm", "input", "select", "editor"]) {
            this[kind] = async (...seen) => this.#next(kind, ...seen)(...seen);
        }
    }

    #next(kind, ...seen) {
        this.dialogs.push(seen.flat().join("\n"));
        const step = this.steps.shift();
        assert.ok(step && kind in step, `Expected ${JSON.stringify(step)}, got ${kind}: ${seen.join("\n")}`);
        return step[kind];
    }

    notify(message) { this.notices.push(message); }
    setEditorText(text) { this.editorText = text; }

    /** Press keys in a full-screen view. Text entries are typed a character at a time. */
    custom(create) {
        return new Promise(resolve => {
            let finished = false;
            const view = create({ terminal: { rows: 30, columns: WIDTH }, requestRender() {} }, theme, getKeybindings(), result => {
                finished = true;
                resolve(result);
            });
            view.focused = true;
            const look = () => {
                const lines = view.render(WIDTH);
                for (const line of lines) assert.ok(visibleWidth(line) <= WIDTH, line);
                this.screens.push(lines.join("\n").replaceAll(CURSOR_MARKER, "").replaceAll(FAKE_CURSOR_MARKERS, ""));
            };
            look();
            for (const entry of this.#next("press", "screen")) {
                for (const key of Object.values(keys).includes(entry) ? [entry] : entry) view.handleInput(key);
                if (!finished) look();
            }
            assert.ok(finished, "The scripted keys left the view open:\n" + this.screens.at(-1));
        });
    }
}

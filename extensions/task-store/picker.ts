import { getMarkdownTheme, getSelectListTheme, type ExtensionCommandContext, type Theme } from "@earendil-works/pi-coding-agent";
import {
    Input, Markdown, matchesKey, SelectList, truncateToWidth, wrapTextWithAnsi,
    type Component, type Focusable, type KeybindingsManager, type TUI,
} from "@earendil-works/pi-tui";

import { parseSearch, TaskStoreError, type Draft, type Filter, type Summary, type Task } from "./records.ts";
import { sourceProblems } from "./sources.ts";
import type { BrowseResult, Store, UpdateResult } from "./store.ts";
import { describeOrigin, describeSource, refineRequest, workRequest } from "./tasks-tool.ts";

const LIST_HELP = "enter open · tab view (open+recent/open/closed/all) · esc close · filters: status: tag: project: session:";
const ITEM_HELP = "enter choose · page up/down scroll · esc back";
/** Lines around the list: heading, search, blank, position, blank and help. */
const LIST_CHROME_ROWS = 6;
const ITEM_CHROME_ROWS = 3;
const MIN_ROWS = 3;
const TITLE_COLUMN = { minPrimaryColumnWidth: 32, maxPrimaryColumnWidth: 72 };

const viewModes = ["default", "open", "closed", "all"] as const;
type ViewMode = typeof viewModes[number];
/** Value of the row between open and closed tasks. Task IDs are never empty, so it cannot name a task. */
const DIVIDER = "";

/** Remove control characters so stored text cannot send commands to the terminal. */
const printable = (text: string) => text.replace(/[^\P{Cc}\n\t]/gu, "");

type Screen = { tui: TUI; theme: Theme; keybindings: KeybindingsManager };
type ListChoice = { search: string; mode: ViewMode } & ({ kind: "open"; id: string } | { kind: "close" });

class ListView implements Component, Focusable {
    readonly #screen: Screen;
    readonly #browse: (filter: Filter) => BrowseResult;
    readonly #here: string;
    readonly #done: (choice: ListChoice) => void;
    readonly #input = new Input({ prompt: "Search: " });
    #mode: ViewMode;
    #result: BrowseResult = { open: [], closed: [], openCount: 0, closedCount: 0, mode: "default" };
    #rows: Summary[] = [];
    #list!: SelectList;
    #problem = "";

    constructor(
        screen: Screen,
        browse: (filter: Filter) => BrowseResult,
        here: string,
        search: string,
        mode: ViewMode,
        done: (choice: ListChoice) => void,
    ) {
        this.#screen = screen;
        this.#browse = browse;
        this.#here = here;
        this.#mode = mode;
        this.#done = done;
        this.#input.setValue(search);
        this.#search();
    }

    get focused(): boolean { return this.#input.focused; }
    set focused(value: boolean) { this.#input.focused = value; }

    #search(): void {
        try {
            const parsed = parseSearch(this.#input.getValue());
            const filter: Filter = parsed.status !== undefined || this.#mode === "default"
                ? parsed
                : { ...parsed, status: this.#mode };
            this.#result = this.#browse(filter);
            this.#rows = [...this.#result.open, ...this.#result.closed];
            this.#problem = "";
        } catch (error) {
            if (!(error instanceof TaskStoreError)) throw error;
            this.#result = { open: [], closed: [], openCount: 0, closedCount: 0, mode: this.#mode };
            this.#rows = [];
            this.#problem = error.message;
        }
        this.#showList(0);
    }

    #showList(selected: number): void {
        const { theme } = this.#screen;
        const { open, closed } = this.#result;
        const row = (item: Summary) => {
            const pinnedHere = item.pinnedSessions.includes(this.#here);
            const marker = item.status === "open" ? (pinnedHere ? "★" : " ") : item.status === "done" ? "✓" : "✗";
            return {
                value: item.id,
                label: `${marker} ${item.id} ${printable(item.title)}`,
                description: [
                    item.status === "open" ? "" : item.status,
                    pinnedHere ? "pinned" : item.pinnedSessions.length ? `${item.pinnedSessions.length} pinned` : "",
                    item.updatedAt.slice(0, 10),
                    ...item.tags.map(tag => "#" + tag),
                ].filter(Boolean).join(" "),
            };
        };
        // The divider appears only between open and closed rows, so it is never first or last and selection can always move past it.
        const divider = open.length > 0 && closed.length > 0 ? [{ value: DIVIDER, label: "── Closed ──" }] : [];
        const dimmed = new Set([DIVIDER, ...closed.map(item => item.id)]);
        const height = Math.max(MIN_ROWS, this.#screen.tui.terminal.rows - LIST_CHROME_ROWS);
        this.#list = new SelectList([...open.map(row), ...divider, ...closed.map(row)], height, getSelectListTheme(), {
            ...TITLE_COLUMN,
            truncatePrimary: ({ text, item, isSelected }) => dimmed.has(item.value) && !isSelected ? theme.fg("dim", text) : text,
        });
        this.#list.setSelectedIndex(selected);
        this.#list.onCancel = () => this.#done({ kind: "close", search: this.#input.getValue(), mode: this.#mode });
        this.#list.onSelect = ({ value }) => this.#done({ kind: "open", id: value, search: this.#input.getValue(), mode: this.#mode });
    }

    #cycleMode(): void {
        this.#mode = viewModes[(viewModes.indexOf(this.#mode) + 1) % viewModes.length];
        this.#search();
    }

    handleInput(data: string): void {
        const { keybindings, tui } = this.#screen;
        if (matchesKey(data, "tab")) this.#cycleMode();
        else if ((["tui.select.up", "tui.select.down", "tui.select.confirm", "tui.select.cancel"] as const).some(key => keybindings.matches(data, key))) {
            this.#list.handleInput(data);
            // Up or down onto the divider moves once more in the same direction.
            if (this.#list.getSelectedItem()?.value === DIVIDER) this.#list.handleInput(data);
        } else {
            const before = this.#input.getValue();
            this.#input.handleInput(data);
            if (this.#input.getValue() !== before) this.#search();
        }
        tui.requestRender();
    }

    render(width: number): string[] {
        const { theme } = this.#screen;
        const { openCount, closedCount, closed, mode } = this.#result;
        const modeLabel = mode === "default"
            ? (closedCount > closed.length ? `showing ${closed.length} recent closed` : "open + closed")
            : mode;
        const heading = `Tasks: ${openCount} open · ${closedCount} closed (${modeLabel})`;
        const empty = this.#problem || "No matching tasks";
        return [
            theme.bold(heading),
            ...this.#input.render(width),
            "",
            ...(this.#rows.length ? this.#list.render(width) : [theme.fg(this.#problem ? "warning" : "muted", empty)]),
            "",
            theme.fg("dim", LIST_HELP),
        ].map(line => truncateToWidth(line, width));
    }

    invalidate(): void {
        this.#input.invalidate();
        this.#list.invalidate();
    }
}

const actionLabels = {
    work: "Work on this",
    refine: "Draft a request to refine it",
    pin: "Pin to this session",
    unpin: "Unpin from this session",
    edit: "Edit title and body",
    open: "Reopen",
    done: "Mark done",
    dropped: "Drop",
};
type Action = keyof typeof actionLabels;

function availableActions(task: Task, here: string): Action[] {
    const open = task.status === "open";
    const pinnedHere = task.pinnedSessions.includes(here);
    const actions: Array<Action | false> = [
        open && "work",
        "refine",
        open && !pinnedHere && "pin",
        pinnedHere && "unpin",
        "edit",
        !open && "open",
        task.status !== "done" && "done",
        task.status !== "dropped" && "dropped",
    ];
    return actions.filter(action => action !== false);
}

class ItemView implements Component {
    readonly #screen: Screen;
    readonly #task: Task;
    readonly #here: string;
    readonly #body: Markdown;
    readonly #actions: SelectList;
    readonly #problems: string[];
    #offset = 0;
    #page = MIN_ROWS;

    constructor(screen: Screen, task: Task, here: string, actions: Action[], done: (action: Action | undefined) => void) {
        this.#screen = screen;
        this.#task = task;
        this.#here = here;
        this.#problems = sourceProblems(task);
        this.#body = new Markdown(printable(task.body) || "(no text)", 0, 0, getMarkdownTheme());
        this.#actions = new SelectList(actions.map(value => ({ value, label: actionLabels[value] })), actions.length, getSelectListTheme());
        this.#actions.onSelect = ({ value }) => done(actions.find(action => action === value));
        this.#actions.onCancel = () => done(undefined);
    }

    #details(width: number): string[] {
        const { theme } = this.#screen;
        const task = this.#task;
        const section = (heading: string, lines: string[]) => lines.length ? ["", theme.bold(heading), ...lines] : [];
        const wrap = (lines: string[]) => lines.flatMap(line => wrapTextWithAnsi(printable(line), width));
        const pinnedHere = task.pinnedSessions.includes(this.#here);
        const pinSummary = task.pinnedSessions.length
            ? `Pinned to: ${task.pinnedSessions.join(", ")}${pinnedHere ? " (this session)" : ""}`
            : "Pinned to: none";
        return [
            ...wrap([
                `${task.status}, revision ${task.revision}, updated ${task.updatedAt}`,
                `Project: ${task.projectRoot}${task.cwd !== task.projectRoot ? ` (cwd: ${task.cwd})` : ""}`,
                pinSummary,
                ...(task.tags.length ? [`Tags: ${task.tags.join(", ")}`] : []),
            ]),
            "",
            ...this.#body.render(width),
            ...section("Sources", wrap([`Saved ${task.createdAt} from ${describeOrigin(task.origin)}`, ...task.refs.map(describeSource)])),
            ...section("Source problems", wrap(this.#problems).map(line => theme.fg("warning", line))),
        ];
    }

    handleInput(data: string): void {
        const { keybindings, tui } = this.#screen;
        if (keybindings.matches(data, "tui.select.pageDown")) this.#offset += this.#page;
        else if (keybindings.matches(data, "tui.select.pageUp")) this.#offset -= this.#page;
        else this.#actions.handleInput(data);
        tui.requestRender();
    }

    render(width: number): string[] {
        const { theme, tui } = this.#screen;
        const details = this.#details(width);
        const actions = this.#actions.render(width);
        this.#page = Math.max(MIN_ROWS, tui.terminal.rows - actions.length - ITEM_CHROME_ROWS);
        this.#offset = Math.max(0, Math.min(this.#offset, details.length - this.#page));
        const end = Math.min(details.length, this.#offset + this.#page);
        const position = details.length > this.#page ? ` · lines ${this.#offset + 1}-${end} of ${details.length}` : "";
        return [
            theme.bold(`${this.#task.id} ${printable(this.#task.title)}`),
            ...details.slice(this.#offset, end),
            "",
            ...actions,
            theme.fg("dim", ITEM_HELP + position),
        ].map(line => truncateToWidth(line, width));
    }

    invalidate(): void {
        this.#body.invalidate();
        this.#actions.invalidate();
    }
}

/** The first line is the title. The body starts after an optional blank line. */
export function splitText(text: string): Draft {
    const [, title = "", body = ""] = /^([^\n]*)\n?\n?([^]*)$/.exec(text) ?? [];
    return { title, body };
}
const joinText = ({ title, body }: Task) => body ? `${title}\n\n${body}` : title;

/** Runs the operator's terminal workflow. The store applies every change, and nothing is sent to an agent until submitted. */
export class Browser {
    readonly #ctx: ExtensionCommandContext;
    readonly #store: Store;
    readonly #here: string;

    constructor(ctx: ExtensionCommandContext, store: Store) {
        this.#ctx = ctx;
        this.#store = store;
        this.#here = ctx.sessionManager.getSessionId();
    }

    async run(search: string): Promise<void> {
        let mode: ViewMode = "default";
        for (;;) {
            const choice = await this.#ctx.ui.custom<ListChoice>((tui, theme, keybindings, done) => new ListView(
                { tui, theme, keybindings }, filter => this.#store.browse(filter), this.#here, search, mode, done,
            ));
            if (choice.kind === "close") return;
            search = choice.search;
            mode = choice.mode;
            if (await this.#openItem(choice.id) === "close") return;
        }
    }

    async #openItem(id: string): Promise<"back" | "close"> {
        for (;;) {
            const task = this.#store.get(id);
            const actions = availableActions(task, this.#here);
            const action = await this.#ctx.ui.custom<Action | undefined>((tui, theme, keybindings, done) =>
                new ItemView({ tui, theme, keybindings }, task, this.#here, actions, done));
            if (!action) return "back";
            if (action === "work") {
                // If the task closed or vanished since the menu opened, show the error and the refreshed task instead.
                const pinned = await this.#attempt(() => this.#store.pin(task.id, this.#here));
                if (!pinned) continue;
                this.#ctx.ui.setEditorText(workRequest(pinned));
                return "close";
            }
            if (action === "refine") {
                this.#ctx.ui.setEditorText(refineRequest(id));
                return "close";
            }
            await this.#attempt(() => this.#perform(action, task));
        }
    }

    /** Show a rejected or failed operation and return undefined. */
    async #attempt<T>(work: () => T | Promise<T>): Promise<T | undefined> {
        try {
            return await work();
        } catch (error) {
            if (!(error instanceof TaskStoreError)) throw error;
            this.#ctx.ui.notify(error.message, "error");
        }
    }

    #report(result: UpdateResult): void {
        if (result.outcome === "conflict") {
            this.#ctx.ui.notify(`${result.id} changed in the meantime, so nothing was saved. Check it and try again`, "warning");
        }
    }

    async #perform(action: Exclude<Action, "work" | "refine">, task: Task): Promise<void> {
        switch (action) {
            case "pin":
                this.#store.pin(task.id, this.#here);
                return;
            case "unpin":
                this.#store.unpin(task.id, this.#here);
                return;
            case "edit":
                return this.#edit(task);
            default:
                this.#report(this.#store.update(task.id, task.revision, { status: action }));
        }
    }

    /**
     * Reopen the editor until the text is saved or abandoned. The editor shows text without control characters, so a save
     * sends only the title or body that differs from that view, and untouched stored text keeps its exact characters.
     */
    async #edit(task: Task): Promise<void> {
        let base = task;
        let draft = printable(joinText(task));
        let resolvingConflict = false;
        for (;;) {
            const heading = resolvingConflict
                ? `${task.id} changed while you were editing. Combine your draft with the saved version below it`
                : `Edit ${task.id}. The first line is the title`;
            const edited = await this.#ctx.ui.editor(heading, draft);
            if (edited === undefined || (resolvingConflict && edited === draft)) return;
            const before = splitText(printable(joinText(base)));
            const after = splitText(edited);
            const changes = {
                ...(after.title !== before.title && { title: after.title }),
                ...(after.body !== before.body && { body: after.body }),
            };
            if (!Object.keys(changes).length) return;
            draft = edited;
            const result = await this.#attempt(() => this.#store.update(task.id, base.revision, changes));
            if (result?.outcome === "updated") return;
            resolvingConflict = result?.outcome === "conflict";
            if (resolvingConflict) {
                base = this.#store.get(task.id);
                draft = `${edited}\n\n--- ${task.id} as saved in revision ${base.revision} ---\n\n${printable(joinText(base))}`;
            }
        }
    }
}

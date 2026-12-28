import { renderMarkdown, safeUrl } from "/markdown.js";

const $ = id => document.getElementById(id);

// The token arrives in the URL fragment. Session storage keeps it for a reload of this tab only.
const TOKEN_KEY = "task-store-token";
const launchToken = new URLSearchParams(location.hash.slice(1)).get("token");
if (launchToken) {
    sessionStorage.setItem(TOKEN_KEY, launchToken);
    history.replaceState(null, "", location.pathname);
}

/** The saved task behind the form, or null for a new one. Its revision guards every content save. */
let current = null;
let currentSessionId = "";
let viewMode = "default";
let dirty = false;
let searchCount = 0;
let openCount = 0;
/** Incremented whenever the editor switches views so delayed responses cannot overwrite another task. */
let viewToken = 0;
/** Incremented on every edit to the form, so a response to an earlier save never replaces newer text. */
let edits = 0;
/** The form controls that hold a task's own fields, by element ID. */
const FIELD_IDS = ["title", "body", "tags", "status"];
/** For a row built from a stored source: that source and what each field first showed, so a field left alone saves its exact stored value. */
const rowSources = new WeakMap();

/** Send a request. Conflicts are ordinary responses, and every other failure throws a message for the user. */
async function send(method, path, body) {
    const headers = { authorization: "Bearer " + sessionStorage.getItem(TOKEN_KEY) };
    if (body !== undefined) headers["content-type"] = "application/json";
    let response;
    try {
        response = await fetch(path, { method, headers, body: JSON.stringify(body) });
    } catch (cause) {
        // fetch rejects with a TypeError when nothing answers.
        if (!(cause instanceof TypeError)) throw cause;
        throw new Error("The editor has been closed in Pi. Copy any unsaved text, then run /tasks web again.", { cause });
    }
    if (response.ok || response.status === 409) return response;
    throw new Error(response.status === 401 ? "This page is no longer authorized. Run /tasks web again." : (await response.json()).error);
}

async function api(method, path, body) {
    const response = await send(method, path, body);
    return { status: response.status, data: await response.json() };
}

/** Run a user action and show any failure without touching the draft. */
function attempt(action) {
    return async event => {
        event?.preventDefault();
        $("message").textContent = "";
        try {
            await action(event);
        } catch (error) {
            $("message").textContent = error.message;
            $("message").scrollIntoView({ block: "nearest" });
        }
    };
}

function element(tag, properties = {}, ...children) {
    const node = Object.assign(document.createElement(tag), properties);
    node.append(...children);
    return node;
}

/** Exclusive modal confirmation: refuses overlapping prompts so one click can never confirm another action. */
function confirmAction(text, label) {
    const dialog = $("confirm");
    if (dialog.open) return Promise.resolve(false);
    $("confirm-text").textContent = text;
    $("confirm-yes").textContent = label;
    dialog.returnValue = "no";
    dialog.showModal();
    return new Promise(resolve => dialog.addEventListener("close", () => resolve(dialog.returnValue === "yes"), { once: true }));
}

async function mayLeaveDraft() {
    return !dirty || confirmAction("Discard your unsaved changes?", "Discard changes");
}

function setDirty(value) {
    dirty = value;
    $("save-state").textContent = value ? "Unsaved changes" : current ? `Saved, revision ${current.revision}` : "";
    $("save-state").dataset.dirty = String(value);
}

function markEdited() {
    edits++;
    setDirty(true);
}

function listRow(item) {
    const pinnedHere = item.pinnedSessions.includes(currentSessionId);
    const marker = item.status === "open" ? (pinnedHere ? "★ " : "") : item.status === "done" ? "✓ " : "✗ ";
    const facts = [
        item.status === "open" ? "" : item.status,
        pinnedHere ? "pinned" : item.pinnedSessions.length ? `${item.pinnedSessions.length} pinned` : "",
        item.updatedAt.slice(0, 10),
        ...item.tags.map(tag => "#" + tag),
    ];
    const open = element("button", { type: "button", title: item.projectRoot },
        `${marker}${item.id} ${item.title}`, element("small", { textContent: facts.filter(Boolean).join(" · ") }));
    open.dataset.id = item.id;
    open.dataset.status = item.status;
    open.ariaCurrent = String(item.id === current?.id);
    open.addEventListener("click", attempt(() => openItem(item.id)));
    return element("li", { className: item.status === "open" ? "" : "closed-item" }, open);
}

function updateViewButtons() {
    for (const button of document.querySelectorAll("[data-view]")) {
        button.ariaPressed = String(button.dataset.view === viewMode);
    }
}

async function refreshList() {
    const request = ++searchCount;
    const params = new URLSearchParams({ search: $("search").value, mode: viewMode });
    const { data } = await api("GET", "/api/items?" + params.toString());
    // A slow earlier search must not replace the results of a later one.
    if (request !== searchCount) return;
    currentSessionId = data.currentSessionId;
    $("list").replaceChildren(...data.open.map(listRow));
    $("closed-list").replaceChildren(...data.closed.map(listRow));
    $("closed-section").hidden = !data.closed.length;
    $("closed-heading").textContent = data.mode === "default" && data.closedCount > data.closed.length
        ? `Closed (recent ${data.closed.length} of ${data.closedCount})`
        : "Closed";
    const total = data.open.length + data.closed.length;
    $("list-status").textContent = total
        ? `${data.openCount} open · ${data.closedCount} closed`
        : "No matching tasks";
    // Pins change without a new revision, so the open task takes its pins from the fresh list, or reads them when a search hides it.
    const listed = [...data.open, ...data.closed].find(item => item.id === current?.id);
    const fresh = listed ?? (current && (await api("GET", "/api/items/" + current.id)).data.item);
    if (request !== searchCount) return;
    if (fresh && current?.id === fresh.id) current = { ...current, pinnedSessions: fresh.pinnedSessions };
    if (current) showPinning();
}

const refFields = {
    external: { target: "Issue key or URL", note: "What it establishes" },
    file: { path: "Absolute path", revision: "Commit or version", note: "What it establishes" },
    session: {
        sessionId: "Session ID", entryId: "Entry ID", sessionPath: "Session file", atEntryId: "Read through entry", note: "What it establishes",
    },
};
const requiredRefFields = new Set(["target", "path", "sessionId"]);

function refRow(ref) {
    const row = element("div", { className: "ref" });
    row.dataset.kind = ref.kind;
    for (const [name, label] of Object.entries(refFields[ref.kind])) {
        const control = name === "note"
            ? element("textarea", { name, value: ref[name] ?? "", rows: 2, className: "ref-note" })
            : element("input", { name, value: ref[name] ?? "", required: requiredRefFields.has(name), autocomplete: "off" });
        row.append(element("label", { className: name === "note" ? "ref-note-label" : "" }, label, control));
    }
    const url = ref.kind === "external" && safeUrl(ref.target);
    if (url) row.append(element("a", { href: url, target: "_blank", rel: "noopener noreferrer", textContent: "Open link" }));
    row.append(element("button", {
        type: "button", textContent: "Remove", onclick: () => {
            row.remove();
            markEdited();
        },
    }));
    return row;
}

/** The value typed into a source field. Inputs are trimmed, and a note keeps its line breaks unless it is blank. */
function enteredValue(control) {
    if (control.tagName === "TEXTAREA") return control.value.trim() ? control.value : "";
    return control.value.trim();
}

/** Read a source row. A field the operator left alone keeps its exact stored value, such as a path that ends in a space. */
function readRow(row) {
    const source = rowSources.get(row);
    const fields = [...row.querySelectorAll("input[name], textarea[name]")].map(control => [
        control.name,
        source && control.value === source.shown[control.name] ? source.ref[control.name] : enteredValue(control),
    ]);
    return { kind: row.dataset.kind, ...Object.fromEntries(fields.filter(([, value]) => value)) };
}

const parseTags = text => text.split(",").map(tag => tag.trim()).filter(Boolean);
/** What the form shows for a saved task. A textarea reports CRLF and CR line breaks as LF, so the body is compared in that form. */
const fieldsOf = item => ({
    title: item?.title ?? "",
    body: (item?.body ?? "").replace(/\r\n?/g, "\n"),
    tags: item?.tags.join(", ") ?? "",
    status: item?.status ?? "open",
});
const formValues = () => Object.fromEntries(FIELD_IDS.map(id => [id, $(id).value]));

/** Build rows for stored sources, remembering each source and what each of its fields first showed. */
function sourceRows(refs) {
    return refs.map(ref => {
        const row = refRow(ref);
        const shown = Object.fromEntries([...row.querySelectorAll("[name]")].map(control => [control.name, control.value]));
        rowSources.set(row, { ref, shown });
        return row;
    });
}

const formRefs = () => [...$("refs").children].map(readRow);
const refKey = ref => JSON.stringify(Object.entries(ref).sort(([a], [b]) => a.localeCompare(b)));
const sameRefs = (a, b) => a.length === b.length && a.every((ref, i) => refKey(ref) === refKey(b[i]));

/** How the draft differs from `saved`, the latest saved revision this page accepted. Fields left out keep their stored text exactly. */
function changedFields(values, saved) {
    const shown = fieldsOf(saved);
    const changes = {};
    if (values.title !== shown.title) changes.title = values.title;
    if (values.body !== shown.body) changes.body = values.body;
    if (values.tags !== shown.tags) changes.tags = parseTags(values.tags);
    if (values.status !== shown.status) changes.status = values.status;
    const refs = formRefs();
    if (!sameRefs(refs, saved.refs)) changes.refs = refs;
    return changes;
}

/** Compare against the submitted form after a save, or the previous revision after a conflict. */
function refreshUneditedFields(before, item) {
    for (const [id, value] of Object.entries(fieldsOf(item))) {
        const field = $(id);
        if (field.value === before[id]) field.value = value;
    }
}

function rebase(base, item) {
    refreshUneditedFields(fieldsOf(base), item);
    if (sameRefs(formRefs(), base.refs)) $("refs").replaceChildren(...sourceRows(item.refs));
    showPreview();
}

function fact(label, value, copy) {
    const description = element("dd", { textContent: value });
    if (copy) {
        description.append(element("button", {
            type: "button", textContent: "Copy", ariaLabel: `Copy ${label.toLowerCase()}`,
            onclick: attempt(() => navigator.clipboard.writeText(copy)),
        }));
    }
    return [element("dt", { textContent: label }), description];
}

function pinSummary(pinnedSessions) {
    const here = pinnedSessions.includes(currentSessionId);
    const others = pinnedSessions.length - (here ? 1 : 0);
    const otherSessions = others === 1 ? "1 other session" : `${others} other sessions`;
    if (here) return others ? `Pinned to this Pi session and ${otherSessions}` : "Pinned to this Pi session";
    return others ? `Pinned to ${otherSessions}` : "Not pinned";
}

function showPinning() {
    $("pinning").hidden = !current;
    if (!current) return;
    const { origin, cwd, projectRoot, createdAt, pinnedSessions } = current;
    const pinnedHere = pinnedSessions.includes(currentSessionId);
    $("pin-state").textContent = pinSummary(pinnedSessions);
    // Offer only the action that applies. Closed tasks cannot be pinned.
    $("pin").disabled = current.status !== "open" || pinnedHere;
    $("unpin").disabled = !pinnedHere;
    $("pin").hidden = $("pin").disabled;
    $("unpin").hidden = $("unpin").disabled;
    $("pins").replaceChildren(...(pinnedSessions.length
        ? pinnedSessions.map(id => element("li", { textContent: id === currentSessionId ? `${id} (this Pi session)` : id }))
        : [element("li", { textContent: "Not pinned to any session", className: "muted" })]));
    $("facts").replaceChildren(
        ...fact("Project", projectRoot, projectRoot),
        ...(cwd !== projectRoot ? fact("Working directory", cwd, cwd) : []),
        ...fact("Saved from session", origin.sessionId, origin.sessionId),
        ...fact("Session file", origin.sessionPath ?? "Not saved", origin.sessionPath),
        ...fact("Saved at entry", `${origin.capturePoint ?? "None"} (${createdAt}). This marks the moment of saving, not an instruction.`, origin.capturePoint),
    );
}

function showPreview() {
    $("preview").replaceChildren(renderMarkdown($("body").value));
}

const statusLabels = { open: "Open", done: "Done", dropped: "Dropped" };

/** Name a source in a few words. A message in the task's own session shows only its entry ID; the tooltip and the editor keep full IDs and paths. */
function sourceSummary(ref, { origin, projectRoot }) {
    switch (ref.kind) {
        case "session": {
            const through = ref.atEntryId ? ` through ${ref.atEntryId}` : "";
            const title = ref.sessionPath ?? ref.sessionId;
            if (ref.sessionId === origin.sessionId) {
                return { kind: ref.entryId ? "Message" : "Session", text: (ref.entryId ?? "this task's session") + through, title };
            }
            return { kind: "Session", text: ref.sessionId + (ref.entryId ? `, message ${ref.entryId}` : "") + through, title };
        }
        case "file": {
            const inProject = ref.path.startsWith(projectRoot) && /[\\/]/.test(ref.path.charAt(projectRoot.length));
            const path = inProject ? ref.path.slice(projectRoot.length + 1) : ref.path;
            return { kind: "File", text: path + (ref.revision ? ` at ${ref.revision}` : ""), title: ref.path };
        }
        case "external": {
            const href = safeUrl(ref.target);
            return { kind: href ? "Link" : "Reference", text: ref.target, title: ref.target, href };
        }
    }
}

function sourceLine(ref, item) {
    const { kind, text, title, href } = sourceSummary(ref, item);
    const target = href
        ? element("a", { href, target: "_blank", rel: "noopener noreferrer", textContent: text })
        : element("code", { textContent: text });
    return element("li", {},
        element("span", { className: "source-id", title }, element("span", { className: "source-kind", textContent: kind }), " ", target),
        element("span", { className: "source-note", textContent: ref.note ?? "" }));
}

function showReader(item) {
    $("read-id").textContent = item.id;
    $("read-title").textContent = item.title;
    $("read-meta").textContent = [
        statusLabels[item.status], ...item.tags.map(tag => "#" + tag), `updated ${item.updatedAt.slice(0, 10)}`, `revision ${item.revision}`,
    ].join(" · ");
    $("read-body").replaceChildren(item.body.trim() ? renderMarkdown(item.body) : element("p", { className: "muted", textContent: "No body" }));
    $("read-sources").replaceChildren(...(item.refs.length
        ? item.refs.map(ref => sourceLine(ref, item))
        : [element("li", { className: "muted", textContent: "No sources" })]));
}

function setEditing(editing) {
    $("reader").hidden = editing;
    $("editor").hidden = !editing;
}

/** Put a saved task on the page for reading, or the blank form for null. The form always holds the task, ready for Edit. */
function show(item, sourceProblems = []) {
    viewToken++;
    current = item;
    $("empty").hidden = true;
    $("conflict").hidden = true;
    $("save").disabled = false;
    $("item-id").textContent = item?.id ?? "New task";
    for (const [id, value] of Object.entries(fieldsOf(item))) $(id).value = value;
    $("status-field").hidden = !item;
    $("refs").replaceChildren(...sourceRows(item?.refs ?? []));
    $("problems").replaceChildren(...sourceProblems.map(problem => element("li", { textContent: problem })));
    if (item) showReader(item);
    setEditing(!item);
    showPreview();
    showPinning();
    setDirty(false);
}

/** Return to the starting page, with no task chosen. */
function showEmpty() {
    viewToken++;
    current = null;
    $("empty").hidden = false;
    $("reader").hidden = true;
    $("editor").hidden = true;
    $("problems").replaceChildren();
    showPinning();
    setDirty(false);
}

async function openItem(id) {
    const request = ++openCount;
    const token = viewToken;
    const { data } = await api("GET", "/api/items/" + id);
    // The operator can still edit the current task while the next one loads, and cannot stack confirmations.
    if (request !== openCount || token !== viewToken || $("confirm").open || !await mayLeaveDraft()) return;
    if (request !== openCount || token !== viewToken) return;
    show(data.item, data.sourceProblems);
    await refreshList();
}

function describeRef(ref) {
    const { kind, note, ...fields } = ref;
    const parts = [kind, ...Object.entries(fields).map(([key, value]) => `${key}=${value}`)];
    return parts.join(" ") + (note ? `: ${note}` : "");
}

/** Show the saved version beside the draft. Saving stays off until the user chooses which text to continue with. */
async function showConflict(id, token, message) {
    if (token !== viewToken) throw new Error(message);
    const { data } = await api("GET", "/api/items/" + id);
    if (token !== viewToken) throw new Error(message);
    const { item, sourceProblems } = data;
    viewToken++;
    $("conflict-message").textContent = message;
    $("conflict-title").textContent = `Revision ${item.revision} (${item.status}): ${item.title}`;
    const refs = item.refs.length
        ? element("ul", {}, ...item.refs.map(ref => element("li", { textContent: describeRef(ref) })))
        : "None";
    $("conflict-fields").replaceChildren(
        element("dt", { textContent: "Tags" }),
        element("dd", { textContent: item.tags.length ? item.tags.join(", ") : "None" }),
        element("dt", { textContent: "Sources" }),
        element("dd", {}, refs),
    );
    $("conflict-body").textContent = item.body || "(empty)";
    $("conflict").hidden = false;
    $("save").disabled = true;
    $("keep-draft").onclick = () => {
        viewToken++;
        rebase(current, item);
        current = item;
        $("conflict").hidden = true;
        $("save").disabled = false;
        showPinning();
        setDirty(true);
        $("body").focus();
    };
    $("discard-draft").onclick = () => show(item, sourceProblems);
    $("conflict").scrollIntoView();
}

async function save() {
    if ($("save").disabled) return;
    const token = viewToken;
    const sent = edits;
    const target = current;
    const values = formValues();
    const changes = target
        ? changedFields(values, target)
        : { title: values.title, body: values.body, tags: parseTags(values.tags), refs: formRefs() };
    if (!Object.keys(changes).length) {
        setDirty(false);
        return;
    }
    $("save").disabled = true;
    try {
        const { status, data } = target
            ? await api("PATCH", "/api/items/" + target.id, { expectedRevision: target.revision, changes })
            : await api("POST", "/api/items", changes);
        if (status === 409) return await showConflict(target.id, token, data.error);
        if (token === viewToken) {
            if (edits === sent) {
                show(data.item, data.sourceProblems);
            } else {
                // Server formatting of titles and tags must not look like a new edit on the next save.
                refreshUneditedFields(values, data.item);
                current = data.item;
                $("item-id").textContent = data.item.id;
                $("status-field").hidden = false;
                showPinning();
                setDirty(true);
            }
        }
    } finally {
        if (token === viewToken) $("save").disabled = !$("conflict").hidden;
    }
    await refreshList();
}

/** Pin or unpin the open task for this Pi session without touching its content revision or unsaved draft. */
async function setPin(pinned) {
    const token = viewToken;
    const target = current;
    if (!target) return;
    const { data } = await api(pinned ? "POST" : "DELETE", `/api/items/${target.id}/pin`);
    if (token === viewToken && current?.id === target.id) {
        current = { ...current, pinnedSessions: data.item.pinnedSessions };
        showPinning();
    }
    await refreshList();
}

async function exportAll() {
    const response = await send("GET", "/api/export");
    const url = URL.createObjectURL(await response.blob());
    element("a", { href: url, download: "tasks.json" }).click();
    URL.revokeObjectURL(url);
}

$("search").addEventListener("input", attempt(refreshList));
for (const button of document.querySelectorAll("[data-view]")) {
    button.addEventListener("click", attempt(async () => {
        viewMode = button.dataset.view;
        updateViewButtons();
        await refreshList();
    }));
}
$("new").addEventListener("click", attempt(async () => {
    if (!await mayLeaveDraft()) return;
    show(null);
    await refreshList();
    $("title").focus();
}));
$("export").addEventListener("click", attempt(exportAll));
$("edit").addEventListener("click", () => {
    setEditing(true);
    $("body").focus();
});
$("cancel").addEventListener("click", attempt(async () => {
    if (!await mayLeaveDraft()) return;
    if (!current) return showEmpty();
    // Reload, so reading shows the latest saved revision, including one that arrived with a conflict.
    const token = viewToken;
    const discardedAt = edits;
    const { data } = await api("GET", "/api/items/" + current.id);
    if (token === viewToken && edits === discardedAt) show(data.item, data.sourceProblems);
}));
$("pin").addEventListener("click", attempt(() => setPin(true)));
$("unpin").addEventListener("click", attempt(() => setPin(false)));
$("editor").addEventListener("submit", attempt(save));
$("editor").addEventListener("input", markEdited);
$("body").addEventListener("input", showPreview);
for (const button of document.querySelectorAll("[data-add-ref]")) {
    button.addEventListener("click", () => {
        const row = refRow({ kind: button.dataset.addRef });
        $("refs").append(row);
        row.querySelector("input").focus();
        markEdited();
    });
}

document.addEventListener("keydown", event => {
    if ((event.metaKey || event.ctrlKey) && event.key === "s") {
        event.preventDefault();
        if (!$("editor").hidden && !$("save").disabled) $("editor").requestSubmit();
    } else if (event.key === "/" && !event.target.closest("input, textarea, select")) {
        event.preventDefault();
        $("search").focus();
    }
});
$("lists").addEventListener("keydown", event => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const buttons = [...$("lists").querySelectorAll("button")];
    buttons[buttons.indexOf(event.target.closest("button")) + step]?.focus();
});
window.addEventListener("beforeunload", event => {
    if (dirty) event.preventDefault();
});
window.addEventListener("focus", attempt(refreshList));
await attempt(refreshList)();

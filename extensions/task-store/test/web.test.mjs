import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { createProfile } from "../test-support/profile.mjs";

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const ORIGINAL_PATH = process.env.PATH;

/** Open the editor through the command and read the URL that the launcher received. */
async function openEditor(connection, launches) {
    await connection.command("web");
    const url = new URL(launches().at(-1).at(-1));
    const token = new URLSearchParams(url.hash.slice(1)).get("token");
    /** node:http allows any Host header, which fetch does not. */
    const send = (method, path, { body, text = body && JSON.stringify(body), headers = {}, auth = "Bearer " + token } = {}) => new Promise((resolve, reject) => {
        const outgoing = request({
            host: url.hostname, port: url.port, method, path,
            headers: { ...(auth && { authorization: auth }), ...(text && { "content-type": "application/json" }), ...headers },
        }, async response => {
            const reply = (await response.toArray()).join("");
            const json = response.headers["content-type"]?.startsWith("application/json") ? JSON.parse(reply) : undefined;
            resolve({ status: response.statusCode, headers: response.headers, text: reply, json });
        });
        outgoing.on("error", reject);
        outgoing.end(text);
    });
    return { url, token, send };
}

async function start(t) {
    const profile = createProfile(t);
    const connection = await profile.connect();
    return { ...profile, connection, ...await openEditor(connection, profile.launches) };
}

test("the API creates, browses, edits, pins, and exports tasks through the same store as the terminal", async t => {
    const { connection, send, home } = await start(t);
    const requestId = connection.say("Track this");
    const refs = [{ kind: "external", target: "ISSUE-412", note: "Ticket" }];
    const created = await send("POST", "/api/items", { body: { title: "From the browser", body: "**Why**", tags: ["web"], refs } });
    assert.equal(created.status, 201);
    const { item } = created.json;
    assert.deepEqual([item.id, item.origin.sessionId, item.origin.capturePoint], ["T1", connection.sessionId, requestId]);
    assert.ok(item.cwd.endsWith(home.split("/").at(-1)));
    await connection.command("add From the terminal");

    const browse = (search, mode = "default") => send("GET", `/api/items?search=${encodeURIComponent(search)}&mode=${mode}`);
    assert.deepEqual((await browse("")).json.open.map(({ id }) => id), ["T2", "T1"]);
    assert.deepEqual((await browse("tag:web ISSUE-412")).json.open.map(({ id }) => id), ["T1"]);
    assert.equal((await browse("status:nonsense")).status, 400);

    // Pinning and unpinning do not bump content revision.
    const pinned = await send("POST", "/api/items/T1/pin");
    assert.equal(pinned.status, 200);
    assert.equal(pinned.json.item.revision, 1);
    assert.deepEqual(pinned.json.item.pinnedSessions, [connection.sessionId]);
    assert.match((await connection.prompt()).tasks, /T1: "From the browser"/);

    const edit = (expectedRevision, changes) => send("PATCH", "/api/items/T1", { body: { expectedRevision, changes } });
    assert.equal((await edit(1, { body: "Saved", status: "done" })).json.item.revision, 2);
    assert.deepEqual(await connection.prompt(), {});
    // Closed task shows up under recent closed in default browse.
    const afterClose = (await browse("")).json;
    assert.deepEqual(afterClose.open.map(i => i.id), ["T2"]);
    assert.deepEqual(afterClose.closed.map(i => i.id), ["T1"]);
    assert.deepEqual([afterClose.openCount, afterClose.closedCount], [1, 1]);
    // Unpin works on closed tasks without bumping revision; pinning a closed task fails with 400.
    const unpinned = await send("DELETE", "/api/items/T1/pin");
    assert.equal(unpinned.status, 200);
    assert.equal(unpinned.json.item.revision, 2);
    assert.deepEqual(unpinned.json.item.pinnedSessions, []);
    assert.equal((await send("POST", "/api/items/T1/pin")).status, 400);

    const stale = await edit(1, { body: "Lost" });
    assert.deepEqual([stale.status, stale.json.revision], [409, 2]);
    rmSync(connection.sessionManager.getSessionFile(), { force: true });
    const read = await send("GET", "/api/items/T1");
    assert.deepEqual([read.json.item.body, read.json.item.status], ["Saved", "done"]);
    assert.match(read.json.sourceProblems.join(), /no file at/);
    assert.equal((await send("GET", "/api/items/T99")).status, 404);

    const exported = await send("GET", "/api/export");
    assert.match(exported.headers["content-disposition"], /attachment/);
    assert.deepEqual(JSON.parse(exported.text).items.map(({ id }) => id), ["T1", "T2"]);
});

test("requests without the token, from another origin or to another host are refused", async t => {
    const { connection, send, url } = await start(t);
    await connection.command("add Local task");
    const change = { body: { title: "Planted" } };
    assert.equal((await send("GET", "/api/items", { auth: null })).status, 401);
    assert.equal((await send("GET", "/api/export", { auth: "Bearer " + "x".repeat(43) })).status, 401);
    assert.equal((await send("GET", "/api/items", { headers: { host: "attacker.example:" + url.port } })).status, 403);
    assert.equal((await send("GET", "/", { headers: { host: "localhost.attacker.example" } })).status, 403);
    assert.equal((await send("POST", "/api/items", { ...change, headers: { origin: "https://attacker.example" } })).status, 403);
    assert.equal((await send("POST", "/api/items", { ...change, headers: { "sec-fetch-site": "cross-site" } })).status, 403);
    assert.equal((await send("POST", "/api/items", { ...change, headers: { "content-type": "text/plain" } })).status, 415);
    assert.equal((await send("POST", "/api/items", { text: "{" })).status, 400);
    assert.equal((await send("POST", "/api/items", { body: { title: "x", path: "/etc/passwd" } })).status, 400);
    const allowed = await send("GET", "/api/items", { headers: { origin: url.origin, "sec-fetch-site": "same-origin" } });
    assert.equal(allowed.status, 200);
    assert.deepEqual(allowed.json.open.map(({ title }) => title), ["Local task"]);
    assert.equal(allowed.headers["cache-control"], "no-store");
    assert.equal(allowed.headers["access-control-allow-origin"], undefined);
});

test("static files are fixed, carry a restrictive policy and contain no task data", async t => {
    const { connection, send } = await start(t);
    await connection.command("add Hidden from static files");
    for (const path of ["/", "/app.js", "/markdown.js", "/style.css", "/marked.js"]) {
        const { status, headers, text } = await send("GET", path, { auth: null });
        assert.equal(status, 200, path);
        assert.match(headers["content-security-policy"], /default-src 'none'/);
        assert.doesNotMatch(headers["content-security-policy"], /unsafe|\*/);
        assert.doesNotMatch(text, /Hidden from static/);
    }
    for (const path of ["/index.ts", "/../store.ts", "/%2e%2e/store.ts", "/web/app.js", "/etc/passwd"]) {
        assert.equal((await send("GET", path)).status, 404, path);
    }
});

test("reopening reuses the listener, and stop or shutdown closes it", async t => {
    const { connection, launches, url, send } = await start(t);
    await connection.command("web orca");
    assert.deepEqual(launches().at(-1), ["tab", "create", "--focus", "--url", url.href]);
    await connection.command("web stop");
    await assert.rejects(send("GET", "/"), { code: "ECONNREFUSED" });

    const reopened = await openEditor(connection, launches);
    assert.notEqual(reopened.token, new URLSearchParams(url.hash.slice(1)).get("token"));
    await connection.shutdown();
    await assert.rejects(reopened.send("GET", "/"), { code: "ECONNREFUSED" });
});

test("a failed launcher is reported without the private URL, and the terminal keeps working", async t => {
    const { connect, stub } = createProfile(t);
    const connection = await connect();
    stub("orca", 'echo "cannot open $*" >&2; exit 3');
    await connection.command("web orca");
    assert.match(connection.ui.notices.at(-1), /Orca.*exit code 3/);
    await connection.command("web glimpse");
    assert.match(connection.ui.notices.at(-1), /Glimpse is not installed/);
    for (const notice of connection.ui.notices) assert.doesNotMatch(notice, /token|127\.0\.0\.1/);
    await connection.command("add Still works");
    assert.match(connection.ui.notices.at(-1), /T1/);
});

test("an installed Glimpse receives the editor URL", async t => {
    const { home, connect } = createProfile(t);
    const source = join(home, "global/glimpseui/src");
    mkdirSync(source, { recursive: true });
    writeFileSync(join(source, "glimpse.mjs"), `import { writeFileSync } from "node:fs";
        export const open = html => writeFileSync(${JSON.stringify(join(home, "glimpse.html"))}, html);`);
    await (await connect()).command("web glimpse");
    assert.match(readFileSync(join(home, "glimpse.html"), "utf8"), /http:\/\/127\.0\.0\.1:\d+\/#token=/);
});

test("unreadable or non-jsonl session refs do not fail writes or reads, and unreadable export returns 500 cleanly", async t => {
    const { home, agentDir, send } = await start(t);
    const locked = join(home, "locked.jsonl");
    const plain = join(home, "plain.txt");
    const alias = join(home, "alias.jsonl");
    writeFileSync(locked, JSON.stringify({ type: "session", version: 3, id: "s1", cwd: home }) + "\n", { mode: 0o000 });
    writeFileSync(plain, JSON.stringify({ type: "session", version: 3, id: "s2", cwd: home }) + "\n");
    symlinkSync(plain, alias);

    const created = await send("POST", "/api/items", {
        body: {
            title: "Restricted sources",
            refs: [
                { kind: "session", sessionId: "s1", sessionPath: locked },
                { kind: "session", sessionId: "s2", sessionPath: plain },
                { kind: "session", sessionId: "s2", sessionPath: alias },
            ],
        },
    });
    assert.equal(created.status, 201);
    assert.match(created.json.sourceProblems.join("\n"), /locked\.jsonl.*could not be read/i);
    assert.match(created.json.sourceProblems.join("\n"), /plain\.txt.*not a Pi session file/i);
    assert.match(created.json.sourceProblems.join("\n"), /alias\.jsonl.*not a Pi session file/i);
    const fetched = await send("GET", "/api/items/" + created.json.item.id);
    assert.equal(fetched.status, 200);
    assert.deepEqual(fetched.json.sourceProblems, created.json.sourceProblems);
    chmodSync(locked, 0o600);
    const restored = await send("GET", "/api/items/" + created.json.item.id);
    assert.equal(restored.status, 200);
    assert.doesNotMatch(restored.json.sourceProblems.join("\n"), /locked\.jsonl/);

    // Corrupt a stored row and verify export fails with HTTP 500 JSON rather than an unhandled headers-sent error.
    let unhandled = null;
    const onUnhandled = error => { unhandled = error; };
    process.once("unhandledRejection", onUnhandled);
    t.after(() => process.removeListener("unhandledRejection", onUnhandled));
    const raw = new DatabaseSync(join(agentDir, "tasks.sqlite"));
    raw.exec("UPDATE items SET tags = '[1]' WHERE id = 1");
    raw.close();
    const exported = await send("GET", "/api/export");
    assert.equal(exported.status, 500);
    assert.match(exported.json.error, /not readable/i);
    await delay(20);
    assert.equal(unhandled, null);
});

test("browser editor handles non-conflicting pins, closed-task discovery, multiline notes, and concurrency", {
    skip: !existsSync(CHROME) && "Requires Google Chrome",
}, async t => {
    const { connection, connect, url, home } = await start(t);
    const otherSession = await connect();
    const create = (title, body = "before", refs = [{ kind: "external", target: "OLD-12" }]) => connection.tasks({
        action: "create", title, body, tags: ["before"], refs,
    });
    await create("First");
    await create("Second", "before", [{ kind: "external", target: "ISSUE-99", note: "Line one\nLine two\nLine three" }]);
    await create("Third");
    await connection.tasks({ action: "update", id: "T3", expectedRevision: 1, status: "done" });
    const readTask = async id => (await connection.tasks({ action: "get", id })).structuredContent.task;

    const chromeDir = mkdtempSync(join(tmpdir(), "task-store-chrome-"));
    const chrome = spawn(CHROME, [
        "--headless=new", "--remote-debugging-port=0", "--no-first-run",
        "--disable-background-networking", "--disable-component-update", "--disable-sync",
        "--user-data-dir=" + chromeDir, "--window-size=1280,900", "about:blank",
    ], { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, PATH: ORIGINAL_PATH } });
    let ws;
    t.after(async () => {
        ws?.close();
        if (chrome.exitCode === null && chrome.signalCode === null) {
            const exited = once(chrome, "exit");
            chrome.kill();
            await exited;
        }
        rmSync(chromeDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });

    const endpoint = await new Promise((resolve, reject) => {
        let stderr = "";
        chrome.stderr.on("data", chunk => {
            stderr += chunk;
            const match = /ws:\/\/(\S+?)\//.exec(stderr);
            if (match) resolve(match[1]);
        });
        chrome.once("error", reject);
        chrome.once("exit", () => reject(new Error("Chrome exited early")));
    });
    const target = (await (await fetch(`http://${endpoint}/json`)).json()).find(item => item.type === "page");
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await once(ws, "open");

    let seq = 0;
    const pending = new Map();
    ws.addEventListener("message", ({ data }) => {
        const message = JSON.parse(data);
        if (!message.id || !pending.has(message.id)) return;
        const { resolve, reject } = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
    });
    const cdp = (method, params = {}) => new Promise((resolve, reject) => {
        pending.set(++seq, { resolve, reject });
        ws.send(JSON.stringify({ id: seq, method, params }));
    });
    const js = async expression => {
        const { result, exceptionDetails } = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
        if (exceptionDetails) throw new Error(expression + ": " + (exceptionDetails.exception?.description ?? exceptionDetails.text));
        return result.value;
    };
    const until = async expression => {
        const deadline = Date.now() + 5000;
        while (!await js(expression)) {
            if (Date.now() > deadline) throw new Error("Timed out waiting for: " + expression);
            await delay(25);
        }
    };
    const click = id => js(`document.getElementById(${JSON.stringify(id)}).click()`);
    const openRow = async id => {
        await js(`document.querySelector('#lists button[data-id="${id}"]').click()`);
        await until(`document.getElementById("read-id").textContent === ${JSON.stringify(id)} && !document.getElementById("reader").hidden`);
    };
    const editRow = async id => {
        await openRow(id);
        await click("edit");
        await until(`!document.getElementById("editor").hidden`);
    };
    const editBody = text => js(`{ const b = document.getElementById("body"); b.value = ${JSON.stringify(text)}; b.dispatchEvent(new Event("input", { bubbles: true })); }`);
    const hold = async (method, path) => {
        await js(`{
            window.release = undefined;
            const send = window.fetch;
            window.fetch = async (url, init) => {
                const response = await send(url, init);
                if ((init?.method ?? "GET") === ${JSON.stringify(method)} && url === ${JSON.stringify(path)}) {
                    window.fetch = send;
                    // Finish reading the body before release so the next browser command sees the handler's updates.
                    const data = await response.json();
                    response.json = async () => data;
                    await new Promise(resolve => { window.release = resolve; });
                }
                return response;
            };
        }`);
        return () => until(`typeof window.release === "function"`);
    };
    const releaseUntilNextRequest = () => js(`new Promise(resolve => {
        const send = window.fetch;
        window.fetch = (url, init) => { window.fetch = send; resolve(); return send(url, init); };
        window.release();
    })`);

    await cdp("Page.enable");
    await cdp("Runtime.enable");
    await cdp("Page.navigate", { url: url.href });
    await until(`document.querySelectorAll("#list li").length === 2 && document.querySelectorAll("#closed-list li").length === 1`);

    // 1. A task opens for reading. Pinning from another session and from the browser does not conflict with an unsaved browser draft.
    await openRow("T1");
    assert.equal(await js(`document.getElementById("editor").hidden`), true);
    assert.match(await js(`document.getElementById("read-sources").innerText`), /OLD-12/);
    await click("edit");
    await editBody("unsaved browser edit");
    await otherSession.tasks({ action: "pin", id: "T1" });
    await click("pin");
    await until(`!document.getElementById("unpin").disabled`);
    assert.equal(await js(`document.getElementById("body").value`), "unsaved browser edit");
    assert.equal(await js(`document.getElementById("conflict").hidden`), true);
    await click("save");
    await until(`document.getElementById("save-state").textContent === "Saved, revision 2"`);
    const savedT1 = await readTask("T1");
    assert.equal(savedT1.body, "unsaved browser edit");
    assert.deepEqual(savedT1.pinnedSessions.toSorted(), [connection.sessionId, otherSession.sessionId].toSorted());

    // 2. Multiline source notes survive an unrelated body-only save in the browser, which returns to reading the saved task.
    await editRow("T2");
    await editBody("updated body only");
    await click("save");
    await until(`document.getElementById("save-state").textContent === "Saved, revision 2"`);
    assert.equal((await readTask("T2")).refs[0].note, "Line one\nLine two\nLine three");
    assert.equal(await js(`document.getElementById("reader").hidden`), false);
    assert.match(await js(`document.getElementById("read-body").innerText`), /updated body only/);
    assert.match(await js(`document.getElementById("read-sources").innerText`), /Line two/);
    // Cancel asks before discarding a draft, then shows the saved task again.
    await click("edit");
    await editBody("abandoned draft");
    const cancelHeld = await hold("GET", "/api/items/T2");
    await click("cancel");
    await until(`document.getElementById("confirm").open`);
    await click("confirm-yes");
    await cancelHeld();
    await editBody("typed after confirming discard");
    await js(`window.release()`);
    assert.equal(await js(`document.getElementById("body").value`), "typed after confirming discard");
    assert.equal(await js(`document.getElementById("editor").hidden`), false);

    await click("cancel");
    await until(`document.getElementById("confirm").open`);
    await click("confirm-yes");
    await until(`!document.getElementById("reader").hidden`);
    assert.match(await js(`document.getElementById("read-body").innerText`), /updated body only/);

    // 3. Real external content edit triggers the conflict view with tags, sources, and body.
    await click("edit");
    await editBody("conflicting draft on T2");
    await connection.tasks({
        action: "update", id: "T2", expectedRevision: 2,
        tags: ["newtag"], refs: [{ kind: "external", target: "REF-999", note: "Added source" }],
    });
    await click("save");
    await until(`!document.getElementById("conflict").hidden`);
    const conflictText = await js(`document.getElementById("conflict").innerText`);
    assert.match(conflictText, /newtag/);
    assert.match(conflictText, /REF-999/);
    assert.match(conflictText, /Added source/);
    await click("keep-draft");
    await until(`document.getElementById("conflict").hidden && !document.getElementById("save").disabled`);
    await click("save");
    await until(`document.getElementById("save-state").textContent === "Saved, revision 4"`);
    // Fields the draft left alone keep the other writer's values.
    const merged = await readTask("T2");
    assert.deepEqual([merged.body, merged.tags, merged.refs], [
        "conflicting draft on T2", ["newtag"], [{ kind: "external", target: "REF-999", note: "Added source" }],
    ]);

    // 4. Closed task T3 is visible below the divider by default and can be reopened cleanly.
    await editRow("T3");
    assert.equal(await js(`document.getElementById("status").value`), "done");
    await js(`const s = document.getElementById("status"); s.value = "open"; s.dispatchEvent(new Event("input", { bubbles: true }));`);
    await click("save");
    await until(`document.querySelectorAll("#list li").length === 3 && document.getElementById("closed-section").hidden`);
    assert.equal((await readTask("T3")).status, "open");

    // 5. Typing during an in-flight save or creation keeps the newer text and prevents duplicates.
    await click("edit");
    await editBody("first save");
    const saveHeld = await hold("PATCH", "/api/items/T3");
    await click("save");
    await saveHeld();
    await editBody("first save, then more");
    await releaseUntilNextRequest();
    assert.equal(await js(`document.getElementById("body").value`), "first save, then more");
    assert.equal(await js(`document.getElementById("save-state").textContent`), "Unsaved changes");
    await click("save");
    await until(`document.getElementById("save-state").textContent === "Saved, revision 5"`);
    assert.equal((await readTask("T3")).body, "first save, then more");

    await click("new");
    await until(`document.getElementById("item-id").textContent === "New task"`);
    await js(`document.getElementById("title").value = "Fourth"`);
    await editBody("initial");
    const createHeld = await hold("POST", "/api/items");
    await click("save");
    await createHeld();
    await editBody("initial plus more");
    await js(`document.getElementById("editor").requestSubmit()`);
    await releaseUntilNextRequest();
    await until(`document.getElementById("item-id").textContent === "T4"`);
    await click("save");
    await until(`document.getElementById("save-state").textContent === "Saved, revision 2"`);
    const found = await connection.tasks({ action: "find", query: "Fourth" });
    assert.deepEqual(found.structuredContent.items.map(item => item.id), ["T4"]);
    assert.equal((await readTask("T4")).body, "initial plus more");

    // 6. Delayed navigation asks before discarding edits, and overlapping confirmations cannot stack.
    await click("edit");
    const navHeld = await hold("GET", "/api/items/T1");
    await js(`document.querySelector('#lists button[data-id="T1"]').click()`);
    await navHeld();
    await editBody("still typing in T4");
    await js(`window.release()`);
    await until(`document.getElementById("confirm").open`);
    // Clicking New while the confirmation dialog is open must not overwrite the open prompt or discard edits.
    await click("new");
    await js(`document.querySelector("#confirm button[value=no]").click()`);
    await until(`!document.getElementById("confirm").open`);
    assert.equal(await js(`document.getElementById("item-id").textContent`), "T4");
    assert.equal(await js(`document.getElementById("body").value`), "still typing in T4");

    // 7. Pins an agent changes while the task is open show in its panel once the browser regains focus.
    await click("save");
    await until(`document.getElementById("save-state").textContent === "Saved, revision 3"`);
    await connection.tasks({ action: "pin", id: "T4" });
    await js(`window.dispatchEvent(new Event("focus"))`);
    await until(`!document.getElementById("unpin").disabled && document.getElementById("pin").disabled`);
    assert.equal(await js(`document.getElementById("pin-state").innerText`), "Pinned to this Pi session");
    await connection.tasks({ action: "unpin", id: "T4" });
    await js(`window.dispatchEvent(new Event("focus"))`);
    await until(`!document.getElementById("pin").disabled && document.getElementById("unpin").disabled`);
    // The panel follows pins even while a search hides the open task from the list.
    const setSearch = text => js(`{ const s = document.getElementById("search"); s.value = ${JSON.stringify(text)}; s.dispatchEvent(new Event("input", { bubbles: true })); }`);
    const oldPinsHeld = await hold("GET", "/api/items/T4");
    await setSearch("Second");
    await oldPinsHeld();
    await connection.tasks({ action: "pin", id: "T4" });
    await js(`window.dispatchEvent(new Event("focus"))`);
    await until(`!document.getElementById("unpin").disabled`);
    await setSearch("");
    await until(`document.querySelector('#lists button[data-id="T4"]')`);
    await js(`window.release()`);
    assert.equal(await js(`document.getElementById("unpin").disabled`), false);

    // 8. Changing only the status leaves untouched stored text and sources exactly as they were.
    const exactRefs = [{ kind: "file", path: join(home, "scope "), note: "Approved\r\nscope " }];
    await connection.tasks({ action: "update", id: "T2", expectedRevision: 4, body: "Before\r\nAfter", refs: exactRefs });
    await editRow("T2");
    await js(`{ const s = document.getElementById("status"); s.value = "done"; s.dispatchEvent(new Event("input", { bubbles: true })); }`);
    await click("save");
    await until(`document.getElementById("save-state").textContent === "Saved, revision 6"`);
    const exact = await readTask("T2");
    assert.deepEqual([exact.status, exact.body, exact.refs], ["done", "Before\r\nAfter", exactRefs]);

    // 9. A field changed back after a conflict is saved as shown, because the draft is compared with the newer revision.
    const setStatus = status => js(`{ const s = document.getElementById("status"); s.value = ${JSON.stringify(status)}; s.dispatchEvent(new Event("input", { bubbles: true })); }`);
    await editRow("T4");
    await setStatus("dropped");
    await connection.tasks({ action: "update", id: "T4", expectedRevision: 3, status: "done" });
    await click("save");
    await until(`!document.getElementById("conflict").hidden`);
    await click("keep-draft");
    await setStatus("open");
    await editBody("Still needs work");
    await click("save");
    await until(`document.getElementById("save-state").textContent === "Saved, revision 5"`);
    const reopened = await readTask("T4");
    assert.deepEqual([reopened.status, reopened.body], ["open", "Still needs work"]);

    // 10. Only the body changed after submission. Formatting the title and tags must not count as another edit.
    await editRow("T1");
    await js(`{
        document.getElementById("title").value = "First  task";
        document.getElementById("tags").value = "api,auth";
        const t = document.querySelector('#refs input[name="target"]');
        t.value = "TICKET-2";
        t.dispatchEvent(new Event("input", { bubbles: true }));
    }`);
    const sourceSaveHeld = await hold("PATCH", "/api/items/T1");
    await click("save");
    await sourceSaveHeld();
    await editBody("next draft");
    await releaseUntilNextRequest();
    await otherSession.tasks({
        action: "update", id: "T1", expectedRevision: 3,
        title: "Confirmed task", tags: ["reviewed"], refs: [{ kind: "external", target: "TICKET-3" }],
    });
    await click("save");
    await until(`!document.getElementById("conflict").hidden`);
    await click("keep-draft");
    await click("save");
    await until(`document.getElementById("save-state").textContent === "Saved, revision 5"`);
    const kept = await readTask("T1");
    assert.deepEqual([kept.body, kept.title, kept.tags, kept.refs], [
        "next draft", "Confirmed task", ["reviewed"], [{ kind: "external", target: "TICKET-3" }],
    ]);

    // 11. Editing only a source's note keeps the rest of that source exactly as stored.
    await editRow("T2");
    await js(`{ const n = document.querySelector('#refs textarea[name="note"]'); n.value = "Updated note"; n.dispatchEvent(new Event("input", { bubbles: true })); }`);
    await click("save");
    await until(`document.getElementById("save-state").textContent === "Saved, revision 7"`);
    assert.deepEqual((await readTask("T2")).refs, [{ ...exactRefs[0], note: "Updated note" }]);
});

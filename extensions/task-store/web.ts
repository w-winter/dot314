import { execFileSync } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type, type Static, type TSchema } from "typebox";
import { Check } from "typebox/value";

import {
    changesSchema, draftSchema, parseSearch, TaskStoreError,
    type ErrorCode, type Filter, type Origin, type StatusFilter, type Task,
} from "./records.ts";
import { sourceProblems } from "./sources.ts";
import type { BrowseResult, Store, UpdateResult } from "./store.ts";

const HOST = "127.0.0.1";
const TOKEN_BYTES = 32;
const require = createRequire(import.meta.url);

const strict = { additionalProperties: false };
const revision = Type.Integer({ minimum: 1 });
const createRequest = Type.Object({ ...draftSchema.properties, pin: Type.Optional(Type.Boolean()) }, strict);
const editRequest = Type.Object({ expectedRevision: revision, changes: changesSchema }, strict);
const tcpAddress = Type.Object({ port: Type.Integer() });

const statusCodes = { invalid: 400, "not-found": 404, busy: 503, storage: 500, incompatible: 500 } satisfies Record<ErrorCode, number>;
const viewModes = new Set<StatusFilter>(["open", "closed", "all"]);

/** Scripts, styles and requests may come only from this listener. Nothing else loads, including images in tasks. */
const policy = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const commonHeaders = {
    "cache-control": "no-store", "content-security-policy": policy, "referrer-policy": "no-referrer", "x-content-type-options": "nosniff",
};

const localAsset = (name: string) => new URL("./web/" + name, import.meta.url);
type Asset = { file: string | URL; type: string };
const assets = {
    "/": { file: localAsset("index.html"), type: "text/html" },
    "/app.js": { file: localAsset("app.js"), type: "text/javascript" },
    "/markdown.js": { file: localAsset("markdown.js"), type: "text/javascript" },
    "/style.css": { file: localAsset("style.css"), type: "text/css" },
    "/marked.js": { file: require.resolve("marked"), type: "text/javascript" },
} satisfies Record<string, Asset>;

export type WebEditor = {
    /** Contains the access token in its fragment. Show it to nobody and log it nowhere. */
    readonly url: string;
    close(): Promise<void>;
};

type Options = {
    store: () => Store;
    /** The session that opened the editor. New tasks record it, and pin/unpin target it. */
    origin: () => Origin;
    cwd: string;
    reportFailure: (message: string) => void;
};

type ApiReply =
    | (BrowseResult & { currentSessionId: string })
    | { item: Task; sourceProblems: string[] }
    | { error: string; revision?: number };

class HttpError extends Error {
    readonly status: number;

    constructor(status: number, message: string) {
        super(message);
        this.status = status;
    }
}

async function readJson<T extends TSchema>(request: IncomingMessage, schema: T): Promise<Static<T>> {
    if (request.headers["content-type"]?.split(";")[0].trim() !== "application/json") {
        throw new HttpError(415, "Send application/json");
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    let value: unknown;
    try {
        value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        throw new HttpError(400, "The request is not valid JSON");
    }
    if (!Check(schema, value)) throw new HttpError(400, "The request has missing or unexpected fields");
    return value;
}

function sendJson(response: ServerResponse, status: number, reply: ApiReply): void {
    response.writeHead(status, { ...commonHeaders, "content-type": "application/json; charset=utf-8" }).end(JSON.stringify(reply));
}

function sendUpdate(response: ServerResponse, result: UpdateResult): void {
    if (result.outcome === "updated") sendJson(response, 200, { item: result.task, sourceProblems: sourceProblems(result.task) });
    else sendJson(response, 409, { error: `${result.id} changed to revision ${result.revision}`, revision: result.revision });
}

function parseBrowseFilter(url: URL): Filter {
    const parsed = parseSearch(url.searchParams.get("search") ?? "");
    const mode = url.searchParams.get("mode") ?? "";
    if (parsed.status !== undefined || !mode || mode === "default") return parsed;
    for (const allowed of viewModes) {
        if (allowed === mode) return { ...parsed, status: allowed };
    }
    throw new HttpError(400, "Mode must be default, open, closed or all");
}

async function handleApi(request: IncomingMessage, response: ServerResponse, url: URL, options: Options): Promise<void> {
    const store = options.store();
    const [, id, part] = /^\/api\/items\/(T\d+)(|\/pin)$/.exec(url.pathname) ?? [];
    switch (`${request.method} ${id ? "item" + part : url.pathname}`) {
        case "GET /api/items": {
            const result = store.browse(parseBrowseFilter(url));
            return sendJson(response, 200, { ...result, currentSessionId: options.origin().sessionId });
        }
        case "POST /api/items": {
            const { pin, ...draft } = await readJson(request, createRequest);
            const item = store.create(draft, options.origin(), options.cwd, { pin });
            return sendJson(response, 201, { item, sourceProblems: sourceProblems(item) });
        }
        case "GET item": {
            const item = store.get(id);
            return sendJson(response, 200, { item, sourceProblems: sourceProblems(item) });
        }
        case "PATCH item": {
            const { expectedRevision, changes } = await readJson(request, editRequest);
            return sendUpdate(response, store.update(id, expectedRevision, changes));
        }
        case "POST item/pin": {
            const item = store.pin(id, options.origin().sessionId);
            return sendJson(response, 200, { item, sourceProblems: sourceProblems(item) });
        }
        case "DELETE item/pin": {
            const item = store.unpin(id, options.origin().sessionId);
            return sendJson(response, 200, { item, sourceProblems: sourceProblems(item) });
        }
        case "GET /api/export": {
            const body = store.exportJson();
            response.writeHead(200, {
                ...commonHeaders, "content-type": "application/json; charset=utf-8", "content-disposition": 'attachment; filename="tasks.json"',
            }).end(body);
            return;
        }
        default:
            throw new HttpError(404, "Not found");
    }
}

/** Refuse other hosts (DNS rebinding) and cross-origin browser requests before looking at the path. */
function requireSameOrigin(request: IncomingMessage, host: string): void {
    const { origin, "sec-fetch-site": site } = request.headers;
    const crossOrigin = origin !== undefined && origin !== "http://" + host;
    const crossSite = site !== undefined && site !== "same-origin" && site !== "none";
    if (request.headers.host !== host || crossOrigin || crossSite) throw new HttpError(403, "Forbidden");
}

function requireToken(request: IncomingMessage, token: string): void {
    const expected = Buffer.from("Bearer " + token);
    const actual = Buffer.from(request.headers.authorization ?? "");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new HttpError(401, "Unauthorized");
}

/** Start a listener on an unused loopback port. `close` ends open connections and with them the token. */
export async function startWebEditor(options: Options): Promise<WebEditor> {
    const token = randomBytes(TOKEN_BYTES).toString("base64url");
    const files = new Map(Object.entries(assets).map(([path, { file, type }]) => [path, { type, content: readFileSync(file) }]));
    let host = "";

    async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
        requireSameOrigin(request, host);
        const url = new URL(request.url ?? "/", "http://" + host);
        const file = request.method === "GET" ? files.get(url.pathname) : undefined;
        if (file) {
            response.writeHead(200, { ...commonHeaders, "content-type": file.type + "; charset=utf-8" }).end(file.content);
            return;
        }
        requireToken(request, token);
        await handleApi(request, response, url, options);
    }

    const server = createServer(async (request, response) => {
        try {
            await handle(request, response);
        } catch (error) {
            if (error instanceof HttpError) return sendJson(response, error.status, { error: error.message });
            if (error instanceof TaskStoreError) return sendJson(response, statusCodes[error.code], { error: error.message });
            const name = error instanceof Error ? error.name : "unknown error";
            options.reportFailure(`The task editor could not answer a ${request.method} request (${name})`);
            sendJson(response, 500, { error: "Unexpected failure" });
        }
    });
    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, HOST, resolve);
    });
    server.on("error", error => options.reportFailure(`The task editor stopped listening (${error.name})`));
    const address = server.address();
    if (!Check(tcpAddress, address)) throw new Error("The task editor has no TCP port");
    host = `${HOST}:${address.port}`;
    return {
        url: `http://${host}/#token=${token}`,
        close: () => new Promise(resolve => {
            server.close(() => resolve());
            server.closeAllConnections();
        }),
    };
}

const launchers = ["browser", "orca", "glimpse"] as const;
export type Launcher = typeof launchers[number];

export function parseLauncher(text: string): Launcher | undefined {
    return text === "" ? "browser" : launchers.find(launcher => launcher === text);
}

type Glimpse = { open: (html: string, options: { width: number; height: number; title: string }) => void };

/** Glimpse is an optional macOS package, so it is resolved only when the operator asks for it. */
async function openGlimpse(url: string): Promise<void> {
    const globalRoot = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
    const entry = join(globalRoot, "glimpseui", "src", "glimpse.mjs");
    if (!existsSync(entry)) throw new TaskStoreError("invalid", "Glimpse is not installed. Run npm install -g glimpseui, or use /tasks web");
    const { open }: Glimpse = await import(pathToFileURL(entry).href);
    open(`<!DOCTYPE html><script>location.replace(${JSON.stringify(url)})</script>`, { width: 1100, height: 760, title: "Tasks" });
}

type LaunchCommand = { name: string; command: (url: string) => [string, string[]] };
const launchCommands = {
    orca: { name: "Orca", command: url => ["orca", ["tab", "create", "--focus", "--url", url]] },
    browser: {
        name: "The system browser",
        command: url => process.platform === "darwin" ? ["open", [url]]
            : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]]
            : ["xdg-open", [url]],
    },
} satisfies Record<Exclude<Launcher, "glimpse">, LaunchCommand>;

/** Open the editor with exactly the launcher the operator chose. Failures omit command output, which can repeat the URL. */
export async function launch(pi: Pick<ExtensionAPI, "exec">, launcher: Launcher, url: string, cwd: string): Promise<void> {
    if (launcher === "glimpse") return openGlimpse(url);
    const { name, command } = launchCommands[launcher];
    const { code } = await pi.exec(...command(url), { cwd });
    if (code !== 0) {
        throw new TaskStoreError("invalid", `${name} could not open the task editor (exit code ${code}). Try another launcher, or close the editor with /tasks web stop`);
    }
}

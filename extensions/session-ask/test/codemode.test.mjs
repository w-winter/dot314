import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const pcc = resolve(import.meta.dirname, "../../../npm/node_modules/@howaboua/pi-codex-conversion/dist/index.js");
const globalRoot = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
const pi = join(globalRoot, "@earendil-works/pi-coding-agent");
const installed = [join(pi, "dist/index.js"), join(pi, "node_modules/@earendil-works/pi-ai/dist/index.js")];

function run(t, args) {
    const home = mkdtempSync(join(tmpdir(), "session-ask-codemode-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const agentDir = join(home, "agent");
    mkdirSync(agentDir);
    execFileSync(process.execPath, [join(import.meta.dirname, "../test-support/run-codemode.mjs"), ...args], {
        cwd: home,
        env: { HOME: home, PI_CODING_AGENT_DIR: agentDir, PATH: process.env.PATH },
    });
}

test("native codemode runs Session Ask through Pi's nested tool hooks", t => {
    run(t, ["@earendil-works/pi-coding-agent", "@earendil-works/pi-ai", 'await describeTool("session_intent")']);
});

test("installed Pi in Code Mode only exposes history through scripts with structured pages", {
    skip: !existsSync(installed[0]) && "Requires an installed Pi SDK",
}, t => run(t, [...installed, 'await api("session_intent")', "", "only"]));

test("PCC exec and notebooks filter intent pages and wait for a slow analyst", {
    skip: !existsSync(pcc) && "Requires an installed pi-codex-conversion",
}, t => {
    run(t, [...installed, 'ALL_TOOLS.find(t => t.name === "session_intent").description', pcc]);
});

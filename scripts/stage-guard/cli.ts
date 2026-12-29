import { spawnSync } from "node:child_process";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { tools } from "./analyzer.ts";
import { complexityRules } from "./complexity.ts";
import { guardedAdd, type Repository, repository } from "./git.ts";
import { lint, type Suite } from "./lint.ts";
import type { Selection, Source } from "./scope.ts";
import { checkCandidate, warningPaths } from "./stage.ts";

const help = [
    "git add -- <paths>",
    "slop-in-diff [--staged | <revisions>] [--whole-file] [-- <paths>]",
    "node scripts/stage-guard/cli.ts <lint|canonical|conditions> [--staged | --base <ref>] [--changed-lines | --whole-file] [--all | <paths>]",
    "canonical and conditions also accept --config <file>",
    "node scripts/stage-guard/cli.ts --doctor [--all]",
].join("\n");

interface ToolCheck {
    name: string;
    command: string;
    args: string[];
}

const CORE_TOOLS: ToolCheck[] = [
    { name: "git", command: process.env.PI_STAGE_GUARD_GIT ?? "git", args: ["--version"] },
    { name: "oxlint", command: join(tools, "oxlint"), args: ["--version"] },
    { name: "slop-scan", command: join(tools, "slop-scan"), args: ["--help"] },
];

const LANGUAGE_TOOLS = {
    python: [
        { name: "uv python", command: "uv", args: ["run", "--offline", "--no-project", "python", "--version"] },
        { name: "ruff", command: "ruff", args: ["--version"] },
        { name: "cccc", command: "cccc", args: ["--version"] },
    ],
    shell: [
        { name: "shellcheck", command: "shellcheck", args: ["--version"] },
        { name: "ast-grep", command: "ast-grep", args: ["--version"] },
    ],
    swift: [
        { name: "swiftlint", command: "swiftlint", args: ["version"] },
        { name: "ast-grep", command: "ast-grep", args: ["--version"] },
        { name: "cccc", command: "cccc", args: ["--version"] },
    ],
    go: [
        { name: "go", command: "go", args: ["version"] },
        { name: "golangci-lint", command: "golangci-lint", args: ["--version"] },
        { name: "ast-grep", command: "ast-grep", args: ["--version"] },
        { name: "cccc", command: "cccc", args: ["--version"] },
    ],
    rust: [
        { name: "ast-grep", command: "ast-grep", args: ["--version"] },
        { name: "cccc", command: "cccc", args: ["--version"] },
    ],
} satisfies Record<string, ToolCheck[]>;

function probeTool(tool: ToolCheck, cache: Map<string, { ok: boolean; detail: string }>) {
    const key = tool.command + "\0" + tool.args.join("\0");
    const cached = cache.get(key);
    if (cached) return cached;
    const result = spawnSync(tool.command, tool.args, { encoding: "utf8" });
    const outcome = result.status === 0
        ? { ok: true, detail: "ready" }
        : { ok: false, detail: (result.error?.message ?? result.stderr).trim() || "missing" };
    cache.set(key, outcome);
    return outcome;
}

function doctor(args: string[]) {
    const requireAll = args.includes("--all");
    if (args.some((arg) => arg !== "--all")) throw new Error(help);
    warningPaths();
    complexityRules();
    const cache = new Map<string, { ok: boolean; detail: string }>();
    let status = 0;
    for (const tool of CORE_TOOLS) {
        const result = probeTool(tool, cache);
        if (result.ok) console.log("core (" + tool.name + "): ready");
        else {
            console.error("core (" + tool.name + "): missing (" + result.detail + ")");
            status = 2;
        }
    }
    for (const [language, checks] of Object.entries(LANGUAGE_TOOLS)) {
        const missing = checks
            .map((tool) => ({ name: tool.name, result: probeTool(tool, cache) }))
            .filter(({ result }) => !result.ok);
        if (!missing.length) {
            console.log(language + ": ready");
        } else {
            const summary = missing.map(({ name, result }) => name + ": " + result.detail).join("; ");
            const line = language + ": missing (" + summary + ")";
            if (requireAll) {
                console.error(line);
                status = 2;
            } else {
                console.log(line);
            }
        }
    }
    return status;
}

function sourceOf(staged: boolean, refs: string[]): Source {
    if (staged) return { kind: "staged" };
    if (refs.length === 2) return { kind: "revision", ref: refs[1] };
    if (!refs.length) return { kind: "working" };
    const value = refs[0];
    if (value.endsWith("^!")) return { kind: "revision", ref: value.slice(0, -2) };
    const range = value.split(/\.{2,3}/);
    return range.length === 2 ? { kind: "revision", ref: range[1] || "HEAD" } : { kind: "working" };
}

function parseOptions(suite: Suite, args: string[]) {
    const separator = args.indexOf("--");
    const { values, positionals } = parseArgs({
        args: separator < 0 ? args : args.slice(0, separator),
        allowPositionals: true,
        options: {
            staged: { type: "boolean" },
            cached: { type: "boolean" },
            base: { type: "string" },
            all: { type: "boolean" },
            "whole-file": { type: "boolean" },
            "changed-lines": { type: "boolean" },
            config: { type: "string" },
        },
    });
    const tail = separator < 0 ? [] : args.slice(separator + 1);
    const files = suite === "scan" ? tail : [...positionals, ...tail];
    const refs = suite === "scan" ? positionals : [];
    if (values.base) refs.push(values.base + "...HEAD");
    const staged = Boolean(values.staged || values.cached);
    if (
        (staged && refs.length > 1) || refs.length > 2 || (values.base && staged) ||
        (values["whole-file"] && values["changed-lines"]) || (values.all && files.length)
    ) throw new Error(help);
    if (values.config && suite !== "canonical" && suite !== "conditions") {
        throw new Error("Specify a single check with --config.");
    }
    return { files, values, staged, refs };
}

function parseSelection(repo: Repository, suite: Suite, args: string[]) {
    const { files, values, staged, refs } = parseOptions(suite, args);
    const source = sourceOf(staged, refs);
    const explicit = files.length > 0 && suite !== "scan";
    const defaultWhole = suite === "canonical" || suite === "conditions" || Boolean(values.all) ||
        (explicit && source.kind === "working");
    const whole = values["whole-file"] || (!values["changed-lines"] && defaultWhole);
    const selection: Selection = {
        source,
        diff: staged ? ["--cached", ...refs] : refs,
        paths: files.map((file) => relative(repo.root, resolve(repo.cwd, file)) || "."),
        whole,
        include: values.all || explicit ? "files" : suite === "scan" ? "diff" : "changes",
    };
    return { selection, config: values.config };
}

async function main([command, ...args]: string[]) {
    if (command === "--doctor") return doctor(args);
    if (command === "--help" || (command !== "git" && args.includes("--help") && !args.includes("--"))) {
        console.log(help);
        return 0;
    }
    if (command === "git") {
        const count = Number(args.shift());
        return guardedAdd(args.slice(0, count), args.slice(count + 1), checkCandidate);
    }
    if (command !== "lint" && command !== "scan" && command !== "canonical" && command !== "conditions") {
        throw new Error(help);
    }
    const repo = repository();
    const { selection, config } = parseSelection(repo, command, args);
    return lint(repo, selection, command, config);
}

try {
    process.exitCode = await main(process.argv.slice(2));
} catch (error) {
    console.error("Stage Guard: " + String(error));
    process.exitCode = 2;
}

import assert from "node:assert/strict";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { cli, fixture } from "./repo.ts";

test("workspace imports see staged declarations, including their deletion", (t) => {
    const { write, repo, git, stage } = fixture(t);
    write(".gitignore", "node_modules/\n");
    write("packages/lib/package.json", '{"name":"lib","types":"index.d.ts"}');
    write("packages/lib/index.d.ts", "export declare function read(): string;\n");
    git("add", "--", ".gitignore", "packages");
    git("commit", "-qm", "workspace");
    mkdirSync(join(repo, "node_modules"));
    symlinkSync("../packages/lib", join(repo, "node_modules/lib"));
    write("packages/lib/index.d.ts", "export declare function read(): string | undefined;\n");
    write("src/read.ts", 'import {read} from "lib";\nexport const label = read() ?? "";\n');
    const staged = stage("src/read.ts");
    assert.equal(staged.code, 1, staged.output);
    assert.match(staged.output, /no-unnecessary-condition/);
    git("rm", "--cached", "--", "packages/lib/index.d.ts");
    const deleted = stage("src/read.ts");
    assert.equal(deleted.code, 2, deleted.output);
    assert.match(deleted.output, /TS2307/);
});

test("an import makes an unlisted source a member of its referenced project", (t) => {
    const { write, stage } = fixture(t);
    write("tsconfig.json", '{"files":[],"references":[{"path":"app.json"},{"path":"tools.json"}]}');
    write("app.json", '{"compilerOptions":{"strict":true},"files":["src/main.ts","globals.d.ts"]}');
    write("tools.json", '{"files":["tools.ts"]}');
    write("tools.ts", "export {};\n");
    write("globals.d.ts", "declare function resolveLabel(): string;\n");
    write("src/main.ts", 'import "./imported";\n');
    write("src/imported.ts", 'export const label = resolveLabel() ?? "none";\n');
    const result = stage("tsconfig.json", "app.json", "tools.json", "tools.ts", "globals.d.ts", "src");
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /src\/imported.ts:1:.*no-unnecessary-condition/);
});

test("standalone scripts outside a references-only solution retain nullability", (t) => {
    const { write, run } = fixture(t);
    write("tsconfig.json", '{"files":[],"references":[{"path":"app.json"},{"path":"tools.json"}]}');
    for (const name of ["app", "tools"]) {
        write(name + ".json", JSON.stringify({ files: [name + ".ts"] }));
        write(name + ".ts", "export {};\n");
    }
    write("standalone.ts", 'export function label(value: string | undefined) { return value ?? ""; }\n');
    const result = run(process.execPath, cli, "conditions", "standalone.ts");
    assert.equal(result.code, 0, result.output);
});

test("config globs discover ignored ambient declarations but not arbitrary untracked ones", (t) => {
    const { write, stage } = fixture(t);
    write(".gitignore", "types/\n");
    write("tsconfig.json", '{"compilerOptions":{"strict":true},"include":["src/**/*","types/**/*.d.ts"]}');
    write("types/labels.d.ts", "declare function resolveLabel(): string;\n");
    write("src/local.d.ts", "declare function localOnly(): string;\n");
    write("src/use.ts", 'export const label = resolveLabel() ?? "none";\nexport const local = localOnly() ?? "";\n');
    const result = stage(".gitignore", "tsconfig.json", "src/use.ts");
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /src\/use.ts:1:.*no-unnecessary-condition/);
    assert.doesNotMatch(result.output, /src\/use.ts:2:.*no-unnecessary-condition/);
});

test("check the project's own no-emit options, not the roots added only for linting", (t) => {
    const { write, run } = fixture(t);
    write("src/app.ts", "export {};\n");
    write("test/app.ts", "export const test = true;\n");
    const check = () => run(process.execPath, cli, "conditions", "test/app.ts");
    write("tsconfig.json", JSON.stringify({
        compilerOptions: { strict: true, rootDir: "src", allowImportingTsExtensions: true },
        include: ["src"],
    }));
    const valid = check();
    assert.equal(valid.code, 0, valid.output);
    write("tsconfig.json", '{"compilerOptions":{"strict":true,"moduleResolution":"nodenext","module":"commonjs"}}');
    const invalid = check();
    assert.equal(invalid.code, 2, invalid.output);
    assert.match(invalid.output, /TS5110/);
    write("tsconfig.json", '{"compilerOptions":{"strict":true},"files":["src/app.ts","missing.d.ts"]}');
    const missing = check();
    assert.equal(missing.code, 2, missing.output);
    assert.match(missing.output, /TS6053.*missing.d.ts/);
});

test("a missing re-export affects its consumer, not users of a different valid export", (t) => {
    const { run, write } = fixture(t);
    write("tsconfig.json", '{"compilerOptions":{"strict":true}}');
    write("leaf.ts", 'export const ok = "ok";\n');
    write("barrel.ts", 'export {ok} from "./leaf";\nexport {read} from "./missing";\n');
    write("valid.ts", 'import {ok} from "./barrel";\nexport const name = ok;\n');
    write("read.ts", 'import {read} from "./barrel";\nexport const label = read() ?? "";\n');
    const check = (file: string) => run(process.execPath, cli, "conditions", file);
    const valid = check("valid.ts");
    assert.equal(valid.code, 0, valid.output);
    const broken = check("read.ts");
    assert.equal(broken.code, 2, broken.output);
    assert.match(broken.output, /barrel.ts:2.*TS2307.*missing/);
    write("missing.ts", "export declare function read(): string;\n");
    const complete = check("read.ts");
    assert.equal(complete.code, 1, complete.output);
    assert.match(complete.output, /no-unnecessary-condition/);
});

test("a missing named export blocks only consumers of that name, even with a spelling suggestion", (t) => {
    const { run, write } = fixture(t);
    write("leaf.ts", 'export function readLabels() { return "ok"; }\n');
    write("barrel.ts", 'export {readLabels, nonexistent, readLabel} from "./leaf";\n');
    write("valid.ts", 'import {readLabels} from "./barrel";\nexport const label = readLabels();\n');
    write("invalid.ts", 'import {readLabel} from "./barrel";\nexport const label = readLabel() ?? "";\n');
    const check = (file: string) => run(process.execPath, cli, "conditions", file);
    const valid = check("valid.ts");
    assert.equal(valid.code, 0, valid.output);
    const missing = check("invalid.ts");
    assert.equal(missing.code, 2, missing.output);
    assert.match(missing.output, /TS2724.*readLabel/);
    assert.doesNotMatch(missing.output, /nonexistent/);
});

test("standalone declaration files cannot hide a missing re-export", (t) => {
    const { run, write } = fixture(t);
    write("api.d.ts", 'export {read} from "./missing";\n');
    write("read.ts", 'import {read} from "./api";\nexport const label = read() ?? "";\n');
    const check = () => run(process.execPath, cli, "conditions", "read.ts");
    const missing = check();
    assert.equal(missing.code, 2, missing.output);
    assert.match(missing.output, /api.d.ts:1.*missing/);
    write("tsconfig.json", '{"compilerOptions":{"strict":true,"skipLibCheck":true}}');
    const skipped = check();
    assert.equal(skipped.code, 2, skipped.output);
    assert.match(skipped.output, /api.d.ts:1.*missing/);
    write("missing.d.ts", "export declare function read(): string;\n");
    const complete = check();
    assert.equal(complete.code, 1, complete.output);
    assert.match(complete.output, /no-unnecessary-condition/);
});

test("missing types in a referenced function's return value reach its consumer", (t) => {
    const { run, write } = fixture(t);
    write("app/tsconfig.json", '{"compilerOptions":{"strict":true},"references":[{"path":"../lib"}]}');
    write("lib/tsconfig.json", '{"compilerOptions":{"strict":true,"composite":true}}');
    write("lib/index.ts", 'import {load} from "./missing";\nexport function read() { return load(); }\n');
    write("app/index.ts", 'import {read} from "../lib";\nexport const label = read() ?? "";\n');
    const result = run(process.execPath, cli, "conditions", "app/index.ts");
    assert.equal(result.code, 2, result.output);
    assert.match(result.output, /lib\/index.ts:1.*TS2307.*missing/);
});

test("the owning referenced project supplies types for members and excluded tests", (t) => {
    const { write, stage, staged } = fixture(t);
    write(
        "tsconfig.json",
        JSON.stringify({ files: [], references: [{ path: "./app.json" }, { path: "./tools.json" }] }),
    );
    write("app.json", '{"extends":"./base.json","include":["src"]}');
    write("base.json", '{"compilerOptions":{"strict":true,"baseUrl":".","paths":{"@app/*":["src/*"]}}}');
    write("tools.json", '{"compilerOptions":{"strict":true},"include":["tools"]}');
    write("tools/build.ts", "export const build = 1;\n");
    write("src/model.ts", "export declare function load(): string;\n");
    for (const dir of ["test", "src"]) {
        write(
            dir + "/read.ts",
            'import {load} from "@app/model";\nimport {basename} from "node:path";\nexport const label = load() ?? basename("empty");\n',
        );
    }
    const result = stage("tsconfig.json", "app.json", "tools.json", "base.json", "src", "test", "tools");
    assert.equal(result.code, 1, result.output);
    for (const dir of ["src", "test"]) assert.ok(result.output.includes(dir + "/read.ts:3:"), result.output);
    assert.equal(staged(), "");
});

test("a referenced project's source supplies types before declaration files are built", (t) => {
    const { write, stage } = fixture(t);
    write("tsconfig.json", '{"files":[],"references":[{"path":"app"},{"path":"lib"}]}');
    write("app/tsconfig.json", '{"compilerOptions":{"strict":true,"composite":true},"references":[{"path":"../lib"}]}');
    write(
        "lib/tsconfig.json",
        '{"compilerOptions":{"strict":true,"composite":true,"declaration":true,"outDir":"dist"}}',
    );
    write("lib/index.ts", 'export function read(){ return "non-null"; }\n');
    write("app/index.ts", 'import { read } from "../lib";\nexport const text = read() ?? "";\n');
    const result = stage("tsconfig.json", "app", "lib");
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /app\/index.ts:2:.*no-unnecessary-condition/);
});

test("staging resolves package subpaths in types alongside Node declarations", (t) => {
    const { write, stage } = fixture(t);
    write(".gitignore", "node_modules/\n");
    write("tsconfig.json", '{"compilerOptions":{"strict":true,"module":"NodeNext","types":["node","vitest/globals"]}}');
    write("read.ts", 'export const label = testName() ?? "none";\nexport const cwd = process.cwd() ?? ".";\n');
    const check = () => stage(".gitignore", "tsconfig.json", "read.ts");
    const missing = check();
    assert.equal(missing.code, 2, missing.output);
    assert.match(missing.output, /TS2688.*vitest\/globals/);

    write("node_modules/vitest/globals.d.ts", "declare function testName(): string;\n");
    const installed = check();
    assert.equal(installed.code, 1, installed.output);
    assert.match(installed.output, /read\.ts:1:.*no-unnecessary-condition/);
    assert.match(installed.output, /read\.ts:2:.*no-unnecessary-condition/);
});

test("ignored generated types, Node globals and dot directories retain typed coverage", (t) => {
    const { write, git, stage } = fixture(t);
    write(".gitignore", "src/gen/\n");
    write("tsconfig.json", '{"compilerOptions":{"strict":true,"types":["node"],"module":"NodeNext"}}');
    git("add", "--", ".gitignore", "tsconfig.json");
    write("src/gen/client.ts", "export declare function load(): string;\n");
    write("src/use.ts", 'import {load} from "./gen/client";\nexport const value = load() ?? "empty";\n');
    write(".github/scripts/script.ts", 'import {join} from "node:path";\nexport const path = join("a", "b") ?? "x";\n');
    const result = stage("src/use.ts", ".github/scripts/script.ts");
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /src\/use.ts:2:.*no-unnecessary-condition/);
    assert.match(result.output, /\.github\/scripts\/script.ts:2:.*no-unnecessary-condition/);
});

test("unrelated eslint-disable comments never hide other files' findings or block a valid edit", (t) => {
    const { write, stage } = fixture(t);
    write("a.ts", [
        "// eslint-disable-next-line no-console, react-hooks/exhaustive-deps -- external lint config covers CLI logging",
        'console.log("hi");',
        "// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- runtime caller can pass undefined",
        'export function read(x: string) { return x ?? ""; }',
    ].join("\n"));
    write("b.ts", 'export function read(x: string) { return x ?? ""; }\n');
    const mixed = stage("a.ts", "b.ts");
    assert.equal(mixed.code, 1, mixed.output);
    assert.match(mixed.output, /b.ts:1:.*no-unnecessary-condition/);
    const clean = stage("a.ts");
    assert.equal(clean.code, 0, clean.output);
});

test("unavailable import types are explicit and other diagnostics are still reported", (t) => {
    const { write, stage, staged } = fixture(t);
    write("a.ts", 'import {load} from "./missing";\nexport const data = load() ?? null;\n');
    write("b.ts", 'export function read(x: string) { return x ?? ""; }\n');
    const result = stage("a.ts", "b.ts");
    assert.equal(result.code, 2, result.output);
    assert.match(result.output, /missing/);
    assert.match(result.output, /b.ts:1:.*no-unnecessary-condition/);
    assert.equal(staged(), "");
});

test("nested logical expressions retain the original typed rule's coverage", (t) => {
    const { write, stage } = fixture(t);
    write(
        "read.ts",
        [
            'export function choose(active: boolean, value: "one" | "two") {',
            '    return (active && value) || "three";',
            "}",
        ].join("\n"),
    );
    const result = stage("read.ts");
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /read.ts:2:.*no-unnecessary-condition/);
});

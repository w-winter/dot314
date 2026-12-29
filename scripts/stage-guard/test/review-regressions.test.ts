import assert from "node:assert/strict";
import { chmodSync, mkdirSync, renameSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { cli, fixture } from "./repo.ts";

test("Go analysis stays offline despite inherited GOPRIVATE and GONOPROXY", (t) => {
    const { write, stage, env } = fixture(t);
    write("go.mod", "module example.com/priv\n\ngo 1.24\n\nrequire private.invalid/mod v0.1.0\n");
    write(
        "go.sum",
        "private.invalid/mod v0.1.0 h1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=\n" +
            "private.invalid/mod v0.1.0/go.mod h1:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=\n",
    );
    write("main.go", 'package priv\nimport _ "private.invalid/mod"\nfunc ok() int { return 1 }\n');
    env.GOPRIVATE = "*.invalid";
    env.GONOPROXY = "*.invalid";
    const result = stage("go.mod", "go.sum", "main.go");
    assert.equal(result.code, 2, result.output);
    assert.match(result.output, /GOPROXY=off|module lookup disabled/i);
    assert.doesNotMatch(result.output, /no such host|dial tcp|https:\/\//i);
});

test("Go handles quotes in package docs and rejects incomplete analyzer reports", (t) => {
    const { write, stage, dir, env } = fixture(t);
    write("go.mod", "module example.com/quoted\n\ngo 1.24\n");
    write(
        "read.go",
        [
            '// Package read treats " as a delimiter.',
            "package read",
            "",
            'import "errors"',
            "",
            'func fail() error { return errors.New("boom") }',
            "func run() { _ = fail() }",
        ].join("\n"),
    );
    const quoted = stage("go.mod", "read.go");
    assert.equal(quoted.code, 1, quoted.output);
    assert.match(quoted.output, /golangci-lint\(errcheck\)/);

    const fakeBin = join(dir, "fakebin");
    const stubGo = write("../fakebin/go", '#!/bin/sh\nprintf \'{"Dir":"/tmp","GoFiles":["read.go"]\'\n');
    chmodSync(stubGo, 0o755);
    env.PATH = fakeBin + ":" + process.env.PATH;
    const truncated = stage("go.mod", "read.go");
    assert.equal(truncated.code, 2, truncated.output);

    unlinkSync(stubGo);
    const stubLint = write("../fakebin/golangci-lint", '#!/bin/sh\necho "{}"\nexit 1\n');
    chmodSync(stubLint, 0o755);
    const emptyFail = stage("go.mod", "read.go");
    assert.equal(emptyFail.code, 2, emptyFail.output);
    assert.match(emptyFail.output, /Issues|invalid|no reported issues/i);
});

test("existing Go diagnostics cannot hide another unchecked call on an added line", (t) => {
    const { write, stage, git, env } = fixture(t);
    write("go.mod", "module example.com/caps\n\ngo 1.24\n");
    const base = [
        "package caps",
        "",
        'import "errors"',
        "",
        'func fail() error { return errors.New("boom") }',
        "",
        "func existing() {",
        "	_ = fail()",
        "	_ = fail()",
        "	_ = fail()",
        "}",
    ].join("\n");
    const goFile = write("caps.go", base + "\n");
    env.PI_STAGE_GUARD_WARNING_PATHS = write("../warn-go.json", JSON.stringify({ roots: [], files: [goFile] }));
    git("add", "--", "go.mod", "caps.go");
    git("commit", "-qm", "three existing unchecked calls");
    delete env.PI_STAGE_GUARD_WARNING_PATHS;

    write("caps.go", base + "\nfunc added() {\n\t_ = fail()\n}\n");
    const added = stage("caps.go");
    assert.equal(added.code, 1, added.output);
    assert.match(added.output, /caps\.go:13:.*golangci-lint\(errcheck\)/);
});

test("an inserted function cannot inherit a neighbor's complexity baseline", (t) => {
    const { write, git, stage, env } = fixture(t);
    const makePy = (name: string, branches: number) =>
        `def ${name}(x: int) -> int:\n` +
        Array.from({ length: branches }, (_, i) => `    if x == ${i}:\n        return ${i}`).join("\n") +
        "\n    return -1\n";
    const makeTs = (name: string, branches: number) =>
        `export function ${name}(x: number): number {\n` +
        Array.from({ length: branches }, (_, i) => `    if (x === ${i}) return ${i};`).join("\n") +
        "\n    return -1;\n}\n";

    const pyFile = write("neighbor.py", makePy("existing", 14));
    const tsFile = write("neighbor.ts", makeTs("existing", 23));
    env.PI_STAGE_GUARD_WARNING_PATHS = write("../warn-nb.json", JSON.stringify({ roots: [], files: [pyFile, tsFile] }));
    git("add", "--", "neighbor.py", "neighbor.ts");
    git("commit", "-qm", "existing heavy functions");
    delete env.PI_STAGE_GUARD_WARNING_PATHS;

    write("neighbor.py", makePy("new_work", 12) + makePy("existing", 2).replace("(x: int)", "(x: int, tag: int = 0)"));
    write("neighbor.ts", makeTs("newWork", 21) + makeTs("existing", 2).replace("(x: number)", "(x: number, _tag?: number)"));
    const result = stage("neighbor.py", "neighbor.ts");
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /neighbor\.py:1\t.*C901.*new_work/);
    assert.match(result.output, /neighbor\.ts:1\t.*complexity/);
});

test("Swift retains cyclomatic_complexity with growth comparison", (t) => {
    const { write, git, stage, env } = fixture(t);
    const makeSwift = (name: string, branches: number) =>
        `func ${name}(_ x: Int) -> Int {\n` +
        Array.from({ length: branches }, (_, i) => `    if x == ${i} { return ${i} }`).join("\n") +
        "\n    return -1\n}\n";

    const swFile = write("cy.swift", makeSwift("heavy", 11));
    const fresh = stage("cy.swift");
    assert.equal(fresh.code, 1, fresh.output);
    assert.match(fresh.output, /cy\.swift:1\t.*cyclomatic_complexity/);

    env.PI_STAGE_GUARD_WARNING_PATHS = write("../warn-sw.json", JSON.stringify({ roots: [], files: [swFile] }));
    git("add", "--", "cy.swift");
    git("commit", "-qm", "legacy swift heavy");
    delete env.PI_STAGE_GUARD_WARNING_PATHS;

    write("cy.swift", "let tag = 1\n" + makeSwift("heavy", 11));
    const unchanged = stage("cy.swift");
    assert.equal(unchanged.code, 0, unchanged.output);
    git("commit", "-qm", "unrelated swift edit");

    write("cy.swift", "let tag = 1\n" + makeSwift("heavy", 12));
    const worsened = stage("cy.swift");
    assert.equal(worsened.code, 1, worsened.output);
    assert.match(worsened.output, /cy\.swift:2\t.*cyclomatic_complexity/);
});

test("error-cause filter rejects overwritten spreads, duplicate cause keys, and misplaced args", (t) => {
    const { write, stage } = fixture(t);
    write(
        "causes.ts",
        [
            "class AppError extends Error {",
            "    constructor(message: string, options?: ErrorOptions, _extra?: ErrorOptions) {",
            "        super(message, options);",
            "    }",
            "}",
            'const options: ErrorOptions = { cause: new Error("unrelated") };',
            "export function spreadOverwrite(work: () => string): string {",
            "    try { return work(); } catch (err) { throw new AppError('load', { cause: err, ...options }); }",
            "}",
            "export function duplicateKey(work: () => string, other: Error): string {",
            "    try { return work(); } catch (err) { throw new AppError('load', { cause: err, cause: other }); }",
            "}",
            "export function thirdArg(work: () => string): string {",
            "    try { return work(); } catch (err) { throw new AppError('load', {}, { cause: err }); }",
            "}",
        ].join("\n"),
    );
    const bad = stage("causes.ts");
    assert.equal(bad.code, 1, bad.output);
    assert.match(bad.output, /causes\.ts:8\t.*error-obscuring/);
    assert.match(bad.output, /causes\.ts:11\t.*error-obscuring/);
    assert.match(bad.output, /causes\.ts:14\t.*error-obscuring/);

    write(
        "causes-ok.ts",
        [
            "class AppError extends Error {}",
            "const meta = { code: 'E' };",
            "export function spreadBefore(work: () => string): string {",
            "    try { return work(); } catch (err) { throw new AppError('load', { ...meta, cause: err }); }",
            "}",
            "export function stdError(work: () => string): string {",
            "    try { return work(); } catch (err) { throw new Error('load', { ...meta, cause: err }); }",
            "}",
            "export function aggregate(work: () => string): string {",
            "    try { return work(); } catch (cause) {",
            "        throw new AggregateError([cause], 'load', { cause });",
            "    }",
            "}",
        ].join("\n"),
    );
    const ok = stage("causes-ok.ts");
    assert.equal(ok.code, 0, ok.output);
});

test("suppression scanner handles JS/TS templates, regexes, JS @ts-ignore, and Python prose", (t) => {
    const { write, stage } = fixture(t);
    write(
        "prose.py",
        [
            "# This module explains when noqa should be used.",
            "# This is why we avoid type: ignore in public code.",
            "VALUE = 1",
        ].join("\n"),
    );
    write(
        "tpl-ok.tsx",
        [
            "export function render(user: string) {",
            "    const tail = `hello ${user} // eslint-disable-next-line no-empty`;",
            "    const regex = /[`]/;",
            "    return { tail, regex };",
            "}",
        ].join("\n"),
    );
    write("compare.js", "export const hasItems = items => items.length > 0;\n");
    const ok = stage("prose.py", "tpl-ok.tsx", "compare.js");
    assert.equal(ok.code, 0, ok.output);

    write(
        "tpl-bad.ts",
        [
            "export function run(user: string) {",
            "    const msg = `hello ${user}`;",
            "    // eslint-disable-next-line @typescript-eslint/no-floating-promises",
            "    Promise.resolve(msg);",
            "    const re = /[`]/;",
            "    // oxlint-disable-next-line complexity",
            "    return re;",
            "}",
        ].join("\n"),
    );
    write("check.js", "// @ts-check\n// @ts-ignore\nexport const count = 1;\n");
    write(
        "note-noqa.py",
        [
            "def f() -> int:",
            "    try:",
            "        return 1",
            "    except Exception:  # note # noqa: BLE001",
            "        return 2",
        ].join("\n"),
    );
    const bad = stage("tpl-bad.ts", "check.js", "note-noqa.py");
    assert.equal(bad.code, 1, bad.output);
    assert.match(bad.output, /tpl-bad\.ts:3\t.*suppression\(eslint-disable\)/);
    assert.match(bad.output, /tpl-bad\.ts:6\t.*suppression\(oxlint-disable\)/);
    assert.match(bad.output, /check\.js:2\t.*ts-comment|check\.js:2\t.*suppression/);
    assert.match(bad.output, /note-noqa\.py:4\t.*suppression\(noqa\)/);
});

test("Rust handles multiline changed lines, strict cfg(test), non-empty Err arms, commented reasons, and ignore directives", (t) => {
    const { write, git, stage } = fixture(t);
    write(
        "src/valid.rs",
        [
            "#[cfg(",
            "    test",
            ")]",
            "mod multi_test { fn ok() { let _ = Some(1).unwrap(); } }",
            "#[cfg(all(test, not(windows)))]",
            "mod unix_test { fn ok() { let _ = Some(2).unwrap(); } }",
            "pub fn handle(r: Result<i32, &str>, p: *const i32) {",
            "    match r { Ok(_) => {}, Err(e) => { /* log */ eprintln!(\"{}\", e); /* done */ } }",
            "    // caller holds exclusive lock over memory slot",
            "    // ast-grep-ignore: rust-undocumented-unsafe",
            "    let _ = unsafe { *p };",
            "}",
            "// retained for external C ABI consumers across crate boundary",
            "// ast-grep-ignore: rust-unexplained-attribute",
            "#[allow(dead_code)]",
            "fn abi_hook() {}",
        ].join("\n"),
    );
    const valid = stage("src/valid.rs");
    assert.equal(valid.code, 0, valid.output);

    write(
        "src/tricky.rs",
        [
            "#[cfg(not(test))]",
            "mod prod_only { pub fn a() { let _ = Some(1).unwrap(); } }",
            "#[cfg(any(test, unix))]",
            "mod mixed_cfg { pub fn b() { let _ = Some(2).unwrap(); } }",
            "#[allow(/* reason = \"fake explanation inside comment\" */ dead_code)]",
            "fn commented_reason() {}",
            "pub fn nested_empty(r: Result<i32, &str>) {",
            "    match r { Ok(_) => {}, Err(_e) => { /* outer /* inner */ outer */ } }",
            "}",
        ].join("\n"),
    );
    const tricky = stage("src/tricky.rs");
    assert.equal(tricky.code, 1, tricky.output);
    assert.match(tricky.output, /src\/tricky\.rs:2\t.*rust-unwrap-prod/);
    assert.match(tricky.output, /src\/tricky\.rs:4\t.*rust-unwrap-prod/);
    assert.match(tricky.output, /src\/tricky\.rs:5\t.*rust-unexplained-attribute/);
    assert.match(tricky.output, /src\/tricky\.rs:8\t.*rust-empty-err-arm/);

    const baseMulti = [
        "#[allow(",
        "    dead_code,",
        '    reason = "retained for public FFI compatibility"',
        ")]",
        "pub fn multi(value: Option<i32>, res: Result<i32, &str>, p: *const i32) {",
        "    let _a = value",
        '        .expect("validated by caller");',
        "    let _b = res",
        "        .is_ok();",
        "    // SAFETY: pointer was validated non-null and aligned above",
        "    let _c = unsafe { *p };",
        "}",
    ].join("\n");
    write("src/multi.rs", baseMulti + "\n");
    git("add", "--", "src/multi.rs");
    git("commit", "-qm", "clean multiline rust");

    write(
        "src/multi.rs",
        baseMulti
            .replace('reason = "retained for public FFI compatibility"', 'reason = ""')
            .replace('.expect("validated by caller");', ".unwrap();")
            .replace("let _b = res\n        .is_ok();", "res\n        .ok();")
            .replace("// SAFETY: pointer was validated non-null and aligned above", "// SAFETY: short") + "\n",
    );
    const multi = stage("src/multi.rs");
    assert.equal(multi.code, 1, multi.output);
    assert.match(multi.output, /rust-unexplained-attribute/);
    assert.match(multi.output, /rust-unwrap-prod/);
    assert.match(multi.output, /rust-discarded-ok/);
    assert.match(multi.output, /rust-undocumented-unsafe/);
});

test("Python multiline operator and attribute edits trigger CPL002 in changed-line mode", (t) => {
    const { write, git, run } = fixture(t);
    const base = [
        "def resolve(data):",
        "    if data.new_name is None:",
        "        data.old_name = (",
        "            data.display_name",
        "        )",
        "    if not data.title:",
        "        return (",
        "            data",
        "            .display_title",
        "        )",
    ].join("\n");
    write("multi.py", base + "\n");
    git("update-index", "--add", "--", "multi.py");

    write(
        "multi.py",
        base
            .replace("            data.display_name", '            data.display_name\n            or "Anonymous"')
            .replace("            .display_title", "            .legacy_title") + "\n",
    );
    const result = run(process.execPath, cli, "canonical", "--changed-lines", "multi.py");
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /CPL002 multi\.py:2:/);
    assert.match(result.output, /CPL002 multi\.py:7:/);
});

test("typed typeof check preserves coverage in vendor and generated TypeScript paths", (t) => {
    const { write, stage } = fixture(t);
    write(
        "vendor/bad.ts",
        'declare const raw: unknown;\nexport const invalid = typeof raw === "string";\n',
    );
    write(
        "generated/good.ts",
        'export function fmt(x: string | number) { return typeof x === "string" ? x : String(x); }\nexport const ok = "a" ?? "b";\n',
    );
    const good = stage("generated/good.ts");
    assert.equal(good.code, 0, good.output);
    const bad = stage("vendor/bad.ts");
    assert.equal(bad.code, 1, bad.output);
    assert.match(bad.output, /vendor\/bad\.ts:2:.*stage-guard\/no-runtime-typeof/);
});

test("focused-test rule checks actual node:test bindings and CommonJS requires without false positives", (t) => {
    const { write, stage } = fixture(t);
    write(
        "service.test.ts",
        [
            'import test from "node:test";',
            "const service = { test(_opts: { only: boolean }) { return true; } };",
            'test("calls domain test method", () => {',
            "    service.test({ only: true });",
            "});",
        ].join("\n"),
    );
    const ok = stage("service.test.ts");
    assert.equal(ok.code, 0, ok.output);

    write(
        "cjs.test.cjs",
        'const { test } = require("node:test");\ntest("focused cjs", { only: true }, () => {});\n',
    );
    write(
        "sub.test.ts",
        'import test from "node:test";\ntest("outer", async (t) => {\n    await t.test("inner", { only: true }, () => {});\n});\n',
    );
    const bad = stage("cjs.test.cjs", "sub.test.ts");
    assert.equal(bad.code, 1, bad.output);
    assert.match(bad.output, /cjs\.test\.cjs:2\t.*focused/);
    assert.match(bad.output, /sub\.test\.ts:3\t.*focused/);
});

test("doctor reports Go missing when ast-grep is absent", (t) => {
    const { dir, env, run, write } = fixture(t);
    const fakeBin = join(dir, "gobin");
    write("../gobin/placeholder", "");
    const links: [string, string][] = [
        ["git", "/usr/bin/git"],
        ["node", process.execPath],
        ["go", run("/usr/bin/which", "go").output.trim()],
        ["golangci-lint", run("/usr/bin/which", "golangci-lint").output.trim()],
        ["cccc", run("/usr/bin/which", "cccc").output.trim()],
    ];
    for (const [name, target] of links) symlinkSync(target, join(fakeBin, name));
    chmodSync(fakeBin, 0o755);
    env.PATH = fakeBin;

    const result = run(process.execPath, cli, "--doctor");
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /go: missing.*ast-grep/);
});

test("renaming a function passes only when its complexity stays the same or improves", (t) => {
    const { write, git, stage, env } = fixture(t);
    const makePy = (name: string, branches: number) =>
        `def ${name}(x: int) -> int:\n` +
        Array.from({ length: branches }, (_, i) => `    if x == ${i}:\n        return ${i}`).join("\n") +
        "\n    return -1\n";
    const makeTs = (name: string, branches: number) =>
        `export function ${name}(x: number): number {\n` +
        Array.from({ length: branches }, (_, i) => `    if (x === ${i}) return ${i};`).join("\n") +
        "\n    return -1;\n}\n";
    const makeSwift = (name: string, branches: number) =>
        `func ${name}(_ x: Int) -> Int {\n` +
        Array.from({ length: branches }, (_, i) => `    if x == ${i} { return ${i} }`).join("\n") +
        "\n    return -1\n}\n";

    const pyFile = write("ren.py", makePy("existing", 14));
    const tsFile = write("ren.ts", makeTs("existing", 23));
    const swFile = write("ren.swift", makeSwift("existing", 11));
    env.PI_STAGE_GUARD_WARNING_PATHS = write("../warn-ren.json", JSON.stringify({ roots: [], files: [pyFile, tsFile, swFile] }));
    git("add", "--", "ren.py", "ren.ts", "ren.swift");
    git("commit", "-qm", "base functions");
    delete env.PI_STAGE_GUARD_WARNING_PATHS;

    write("ren.py", makePy("renamed", 14));
    write("ren.ts", makeTs("renamed", 23));
    write("ren.swift", makeSwift("renamed", 11));
    const flatRename = stage("ren.py", "ren.ts", "ren.swift");
    assert.equal(flatRename.code, 0, flatRename.output);
    git("commit", "-qm", "flat rename");

    const header = "# Order matters.\n# Rows use zero-based keys.\n# Negative keys have no match.\n";
    write("ren.py", header + makePy("simpler", 12));
    const improvedRename = stage("ren.py");
    assert.equal(improvedRename.code, 0, improvedRename.output);
    git("commit", "-qm", "improved rename");

    write("ren.py", header + makePy("worse", 13));
    const worsenedRename = stage("ren.py");
    assert.equal(worsenedRename.code, 1, worsenedRename.output);
    assert.match(worsenedRename.output, /ren\.py:4\t.*C901/);
});

test("cause filter rejects earlier spread args and computed/accessor cause overwrites", (t) => {
    const { write, stage } = fixture(t);
    write(
        "cause-edge.ts",
        [
            "class AppError extends Error {",
            "    constructor(..._args: unknown[]) { super('wrapped'); }",
            "}",
            "const args: unknown[] = ['load', {}];",
            'const key = "cause";',
            "export function spreadBeforeOptions(work: () => string): string {",
            "    try { return work(); } catch (err) { throw new AppError(...args, { cause: err }); }",
            "}",
            "export function accessorOverwrite(work: () => string, other: Error): string {",
            "    try { return work(); } catch (err) { throw new Error('load', { cause: err, get [key]() { return other; } }); }",
            "}",
        ].join("\n"),
    );
    const bad = stage("cause-edge.ts");
    assert.equal(bad.code, 1, bad.output);
    assert.match(bad.output, /cause-edge\.ts:7\t.*error-obscuring/);
    assert.match(bad.output, /cause-edge\.ts:10\t.*error-obscuring/);
});

test("suppression checker catches file-wide ruff/flake8 noqa, trailing-text noqa, and colon-form JS @ts-expect-error", (t) => {
    const { write, stage } = fixture(t);
    write("file-ruff.py", "# ruff: noqa: F821\nprint(undefined_name)\n");
    write("file-flake8.py", "# flake8: noqa: F821\nprint(undefined_name)\n");
    write("inline-paren.py", "def f() -> int:\n    return undefined_name  # noqa: F821  (why?)\n");
    write("colon.js", "// @ts-check\n// @ts-expect-error: hi\nexport const result = (123).toUpperCase();\n");
    const bad = stage("file-ruff.py", "file-flake8.py", "inline-paren.py", "colon.js");
    assert.equal(bad.code, 1, bad.output);
    assert.match(bad.output, /file-ruff\.py:1\t.*suppression\(noqa\)/);
    assert.match(bad.output, /file-flake8\.py:1\t.*suppression\(noqa\)/);
    assert.match(bad.output, /inline-paren\.py:2\t.*suppression\(noqa\)/);
    assert.match(bad.output, /colon\.js:2\t.*suppression\(ts-comment\)/);

    write(
        "explained-file.py",
        "# ruff: noqa: F821 -- runtime injects globals into plugin entrypoint\nprint(undefined_name)\n",
    );
    write(
        "colon-ok.js",
        "// @ts-check\n// @ts-expect-error: intentional runtime test of missing method\nexport const value = 1;\n",
    );
    const ok = stage("explained-file.py", "colon-ok.js");
    assert.equal(ok.code, 0, ok.output);
});

test("Rust distinguishes discarded results, unrelated comments, and production build flags", (t) => {
    const { write, git, stage, env } = fixture(t);
    const base = [
        "pub fn run(result: Result<i32, &str>, p: *const i32) {",
        "    let _maybe = result",
        "        .ok();",
        "    let _unrelated = 1; // counter for later",
        "    unsafe { *p };",
        "}",
    ].join("\n");
    const rsFile = write("src/edge.rs", base + "\n");
    env.PI_STAGE_GUARD_WARNING_PATHS = write("../warn-rs.json", JSON.stringify({ roots: [], files: [rsFile] }));
    git("add", "--", "src/edge.rs");
    git("commit", "-qm", "base rust");
    delete env.PI_STAGE_GUARD_WARNING_PATHS;

    write("src/edge.rs", base.replace("_unrelated = 1", "_unrelated = 2") + "\n");
    const unrelated = stage("src/edge.rs");
    assert.equal(unrelated.code, 0, unrelated.output);
    git("commit", "-qm", "unrelated edit");

    write(
        "src/edge.rs",
        base.replace("_unrelated = 1", "_unrelated = 2").replace("let _maybe = result", "result") + "\n",
    );
    const droppedBinding = stage("src/edge.rs");
    assert.equal(droppedBinding.code, 1, droppedBinding.output);
    assert.match(droppedBinding.output, /rust-discarded-ok/);

    write(
        "src/feat.rs",
        [
            '#[cfg(all(unix, feature = "test"))]',
            "pub fn load(value: Option<u32>) -> u32 {",
            "    value.unwrap()",
            "}",
            '#[doc = "See crate::test for an example."]',
            "pub fn documented() { Some(1).unwrap(); }",
            '#[cfg(all(unix, feature = "network", test))]',
            "mod checks { fn helper() { Some(2).unwrap(); } }",
        ].join("\n"),
    );
    const feat = stage("src/feat.rs");
    assert.equal(feat.code, 1, feat.output);
    assert.match(feat.output, /src\/feat\.rs:3\t.*rust-unwrap-prod/);
    assert.match(feat.output, /src\/feat\.rs:6\t.*rust-unwrap-prod/);
    assert.doesNotMatch(feat.output, /src\/feat\.rs:8\t.*rust-unwrap-prod/);
});

test("excluded TypeScript typeof pass enforces missing-type errors and preserves rename eligibility", (t) => {
    const { write, git, stage, repo, env } = fixture(t);
    write("vendor/missing.ts", 'import { raw } from "./absent";\nexport const ok = typeof raw === "string";\n');
    const missing = stage("vendor/missing.ts");
    assert.equal(missing.code, 2, missing.output);
    assert.match(missing.output, /TS2307/);

    write("badcfg/tsconfig.json", '{"compilerOptions":{"strict":true,"moduleResolution":"nodenext","module":"commonjs"}}');
    write("badcfg/vendor/union.ts", 'export const f = (x: string | number) => (typeof x === "string" ? x : String(x));\n');
    const badCfg = stage("badcfg/tsconfig.json", "badcfg/vendor/union.ts");
    assert.equal(badCfg.code, 2, badCfg.output);
    assert.match(badCfg.output, /TS5110/);

    // Only the condition rules gain coverage when the files move out of vendor/.
    const vendorFile = write(
        "vendor/first.ts",
        'declare const raw: unknown;\nexport const checked = typeof raw === "string";\n',
    );
    const vendorCond = write(
        "vendor/cond.ts",
        'export function read(x: string) { return x ?? ""; }\n',
    );
    env.PI_STAGE_GUARD_WARNING_PATHS = write("../warn-ren-ts.json", JSON.stringify({ roots: [], files: [vendorFile, vendorCond] }));
    git("add", "--", "vendor/first.ts", "vendor/cond.ts");
    git("commit", "-qm", "vendor files");
    delete env.PI_STAGE_GUARD_WARNING_PATHS;

    mkdirSync(join(repo, "src"), { recursive: true });
    renameSync(vendorFile, join(repo, "src/second.ts"));
    const pureRename = stage("vendor/first.ts", "src/second.ts");
    assert.equal(pureRename.code, 0, pureRename.output);

    renameSync(vendorCond, join(repo, "src/cond.ts"));
    const newlyCovered = stage("vendor/cond.ts", "src/cond.ts");
    assert.equal(newlyCovered.code, 1, newlyCovered.output);
    assert.match(newlyCovered.output, /src\/cond\.ts:1:.*no-unnecessary-condition/);
});

test("focused-test rule resolves ESM default member calls and ignores shadowed identifiers", (t) => {
    const { write, stage } = fixture(t);
    write(
        "default-member.test.ts",
        [
            'import nt from "node:test";',
            'nt.test("focused via default export member", { only: true }, () => {});',
        ].join("\n"),
    );
    const bad = stage("default-member.test.ts");
    assert.equal(bad.code, 1, bad.output);
    assert.match(bad.output, /default-member\.test\.ts:2\t.*focused/);

    write(
        "shadowed.test.ts",
        [
            'import test from "node:test";',
            "interface Checker { test(opts: { only: boolean }): boolean }",
            "function runLocal(test: (opts: { only: boolean }) => boolean, items: Checker[]) {",
            "    test({ only: true });",
            "    return items.map((t) => t.test({ only: true }));",
            "}",
            'test("outer", (t) => {',
            "    const items: Checker[] = [{ test: () => true }];",
            "    const run = (t: Checker) => t.test({ only: true });",
            "    run(items[0]);",
            "    runLocal(() => true, items);",
            "    void t;",
            "});",
        ].join("\n"),
    );
    const ok = stage("shadowed.test.ts");
    assert.equal(ok.code, 0, ok.output);
});

test("renaming a method keeps its own score even with a blank line, nested function, or namesake", (t) => {
    const { write, git, stage } = fixture(t);
    const py = "def read(x):\n\n" + "    if x: return 1\n".repeat(12) + "    return 0\n";
    const ts = "class Other { read() { return 1; } }\nclass Store {\n    read(x: number) {\n" +
        "        function empty() { return 0; }\n" +
        Array.from({ length: 22 }, (_, i) => "        if (x === " + i + ") return x;\n").join("") +
        "        return empty();\n    }\n}\n";
    write("methods.ts", ts);
    write("functions.py", py);
    git("update-index", "--add", "--", "methods.ts", "functions.py");
    git("commit", "-qm", "existing functions");
    write("methods.ts", ts.replace("read(x", "lookup(x"));
    write("functions.py", py.replace("read(x", "lookup(x"));
    const renamed = stage("methods.ts", "functions.py");
    assert.equal(renamed.code, 0, renamed.output);

    const oldFile = "def legacy(x):\n" +
        Array.from({ length: 12 }, (_, i) => `    if x == ${i}: return ${i}\n`).join("") +
        "    return -1\n";
    const newFile = "def fresh(y):\n" +
        Array.from({ length: 12 }, (_, i) => `    if y == ${i + 100}: return y\n`).join("") +
        "    return 999\n";
    write("rewrite.py", oldFile);
    git("update-index", "--add", "--", "rewrite.py");
    git("commit", "-qm", "original file before full rewrite");
    write("rewrite.py", newFile);
    const rewritten = stage("rewrite.py");
    assert.equal(rewritten.code, 1, rewritten.output);
    assert.match(rewritten.output, /rewrite\.py:1\t.*C901.*fresh/);
});

test("replacing or deleting the reason for an unchanged Rust unsafe block requires a new justification", (t) => {
    const { write, git, stage } = fixture(t);
    const reason = "    // SAFETY: caller provides a valid pointer\n";
    const code = "fn read(p: *const u8) -> u8 {\n" + reason + "    unsafe { *p }\n}\n";
    write("read.rs", code);
    git("add", "--", "read.rs");
    git("commit", "-qm", "documented pointer");
    for (const comment of ["    // TODO\n", ""]) {
        write("read.rs", code.replace(reason, comment));
        const result = stage("read.rs");
        assert.equal(result.code, 1, result.output);
        assert.match(result.output, /rust-undocumented-unsafe/);
    }
});

test("editing only the explanation of a shell, Swift, or Rust suppression still checks its length", (t) => {
    const { write, git, stage } = fixture(t);
    const files = {
        "args.sh": "#!/bin/sh\n# Word splitting is required here\n# shellcheck disable=SC2086\necho $1\n",
        "name.swift": "// Input was validated by the caller\n// swiftlint:disable:next force_unwrapping\nlet id = value!\n",
        "lookup.rs": "fn key(v: Option<u8>) -> u8 {\n// This key is always present\n// ast-grep-ignore: rust-unwrap-prod\nv.unwrap()\n}\n",
    };
    for (const [file, text] of Object.entries(files)) write(file, text);
    git("add", "--", ...Object.keys(files));
    git("commit", "-qm", "explained directives");
    for (const [file, text] of Object.entries(files)) write(file, text.replace(/^(#|\/\/) [A-Z].*$/m, "$1 TODO"));
    const result = stage(...Object.keys(files));
    assert.equal(result.code, 1, result.output);
    for (const file of Object.keys(files)) assert.ok(result.output.includes(file + ":"), result.output);
});

test("only effective, unmodified causes count as preserved errors", (t) => {
    const { write, stage } = fixture(t);
    write("lost.ts", [
        "class Replaced extends Error {",
        "    constructor(code: number, message: string, ids: number[], options: ErrorOptions) {",
        "        super(message, options);",
        "        this.cause = undefined;",
        "    }",
        "}",
        "class Cleared extends Error { cause = undefined; }",
        "export function read(work: () => void, other: Error) {",
        '    try { work(); } catch (cause) { cause = other; throw new AggregateError([], "message", { cause }); }',
        '    try { work(); } catch (cause) { throw new Replaced(1, "message", [], { cause }); }',
        '    try { work(); } catch (cause) { throw new Cleared("message", { cause }); }',
        "}",
    ].join("\n"));
    const bad = stage("lost.ts");
    assert.equal(bad.code, 1, bad.output);
    assert.match(bad.output, /lost\.ts:9.*preserve-caught-error/);
    assert.match(bad.output, /lost\.ts:10.*error-obscuring/);
    assert.match(bad.output, /lost\.ts:11.*error-obscuring/);
    write("wrap.js", 'class AppError extends Error {}\nexport function read(f) {\n    try { return f(); } catch (cause) { throw new AppError("read", { cause }); }\n}\n');
    const good = stage("wrap.js");
    assert.equal(good.code, 0, good.output);
});

test("a JavaScript parser acquires the typed typeof rule on a pure rename", (t) => {
    const { write, repo, git, stage } = fixture(t);
    const file = write("read.js", 'export function parseData(raw = JSON.parse("null")) {\n    return typeof raw === "string";\n}\n');
    git("add", "--", "read.js");
    git("commit", "-qm", "JavaScript parser");
    renameSync(file, join(repo, "read.ts"));
    const result = stage("read.js", "read.ts");
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /stage-guard\/no-runtime-typeof/);
});

test("JavaScript expect-error directives need reasons regardless of punctuation", (t) => {
    const { write, stage } = fixture(t);
    write("method.js", "// @ts-check\n// @ts-expect-error(#123)\nexport const result = (123).toUpperCase();\n");
    const result = stage("method.js");
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /method\.js:2.*suppression\(ts-comment\)/);
});

test("named node:test aliases keep the default runner's members but a local require is unrelated", (t) => {
    const { write, stage } = fixture(t);
    write("aliases.test.js", [
        'import { default as nt, test as named } from "node:test";',
        'nt("one", { only: true }, () => {});',
        'named.test("two", { only: true }, () => {});',
    ].join("\n"));
    write("local.js", 'export function dispatch(require) {\n    const test = require("node:test");\n    return test({ only: true });\n}\n');
    const result = stage("aliases.test.js", "local.js");
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /aliases\.test\.js:2.*focused/);
    assert.match(result.output, /aliases\.test\.js:3.*focused/);
    assert.doesNotMatch(result.output, /local\.js:/);
});

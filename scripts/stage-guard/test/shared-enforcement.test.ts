import assert from "node:assert/strict";
import { chmodSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { cli, fixture } from "./repo.ts";

test("suppression accountability blocks unexplained directives and ignores suppression text in strings", (t) => {
    const { write, stage, staged } = fixture(t);
    write("go.mod", "module example.com/supp\n\ngo 1.24\n");
    write(
        "strings.ts",
        [
            'export const a = "/* eslint-disable */ // oxlint-disable-next-line";',
            'export const b = "// SAFETY:";',
            "export const c = `// eslint-disable-next-line no-empty`;",
        ].join("\n"),
    );
    write("strings.py", 'MSG = "# noqa: BLE001 # type: ignore"\n');
    write("strings.sh", '#!/usr/bin/env bash\nMSG="# shellcheck disable=SC2086"\necho "$MSG"\n');
    write("strings.swift", 'let msg = "// swiftlint:disable:next force_unwrapping"\n');
    write("strings.go", 'package supp\nconst msg = "//nolint:errcheck"\n');
    write("strings.rs", 'pub const MSG: &str = "// SAFETY: // ast-grep-ignore";\n');
    const stringsOk = stage("go.mod", "strings.ts", "strings.py", "strings.sh", "strings.swift", "strings.go", "strings.rs");
    assert.equal(stringsOk.code, 0, stringsOk.output);
    assert.equal(staged(), "go.mod\0strings.go\0strings.py\0strings.rs\0strings.sh\0strings.swift\0strings.ts\0");

    write(
        "bare.ts",
        [
            "/* oxlint-disable */",
            "// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition",
            "export const x = 1;",
        ].join("\n"),
    );
    write(
        "bare-safety.ts",
        [
            "// SAFETY:",
            "export const y = ({ a: 1 } as { a: number });",
        ].join("\n"),
    );
    write("bare.py", "def f():\n    try:\n        return 1\n    except Exception:  # noqa: BLE001\n        return 2\n");
    write("bare.sh", "#!/usr/bin/env bash\n# shellcheck disable=SC2086\necho $1\n");
    write("bare.swift", "// swiftlint:disable:next force_unwrapping\nlet x = Optional(1)!\n");
    write("bare.go", "package supp\nfunc g() error { return nil }\nfunc f() { _ = g() //nolint:errcheck // x\n}\n");
    write("bare.rs", "pub fn f(x: Option<i32>) -> i32 {\n    // ast-grep-ignore: rust-unwrap-prod\n    x.unwrap()\n}\n");
    const bare = stage("bare.ts", "bare-safety.ts", "bare.py", "bare.sh", "bare.swift", "bare.go", "bare.rs");
    assert.equal(bare.code, 1, bare.output);
    for (
        const location of [
            "bare.ts:1",
            "bare.ts:2",
            "bare-safety.ts:2",
            "bare.py:4",
            "bare.sh:2",
            "bare.swift:1",
            "bare.go:3",
            "bare.rs:2",
        ]
    ) {
        assert.ok(bare.output.includes(location), location + "\n" + bare.output);
    }

    write(
        "explained.ts",
        [
            "// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- runtime caller passes nullable payload",
            'export function read(x: string) { return x ?? ""; }',
        ].join("\n"),
    );
    write(
        "explained.py",
        [
            "def f() -> int:",
            "    try:",
            "        return 1",
            "    except Exception:  # noqa: BLE001 -- top-level plugin boundary logs all failures",
            "        return 2",
        ].join("\n"),
    );
    write("explained.sh", "#!/usr/bin/env bash\n# shellcheck disable=SC2086 # intentionally split extra CLI flags\necho $1\n");
    write(
        "explained.swift",
        "// swiftlint:disable:next force_unwrapping - caller guarantees non-nil literal\nlet x = Optional(1)!\n",
    );
    write(
        "explained.go",
        "package supp\nfunc g2() error { return nil }\nfunc f2() { _ = g2() //nolint:errcheck // best-effort cleanup on shutdown path\n}\n",
    );
    write(
        "explained.rs",
        "pub fn f2(x: Option<i32>) -> i32 {\n    // caller validated option non-empty above\n    // ast-grep-ignore: rust-unwrap-prod\n    x.unwrap()\n}\n",
    );
    const explained = stage("explained.ts", "explained.py", "explained.sh", "explained.swift", "explained.go", "explained.rs");
    assert.equal(explained.code, 0, explained.output);
});

test("editing only a justification cannot leave an unexplained assertion or compatibility branch", (t) => {
    const { write, git, stage } = fixture(t);
    const source = [
        "declare const raw: unknown;",
        "// SAFETY: the source validates the account ID",
        "export const id = raw as string;",
        "// compat-ok: older events still use legacyName",
        "export const label = row.name ?? row.legacyName;",
    ].join("\n");
    write("events.ts", source);
    git("add", "--", "events.ts");
    git("commit", "-qm", "explained exceptions");
    write("events.ts", source.replace(/: (the source|older events).*/g, ":"));
    const changed = stage("events.ts");
    assert.equal(changed.code, 1, changed.output);
    assert.match(changed.output, /SAFETY:/);
    assert.match(changed.output, /compat-ok:/);
});

test("prose mentioning suppression markers cannot authorize an exception", (t) => {
    const { write, stage } = fixture(t);
    write("data.ts", "declare const raw: unknown;\n// The SAFETY: marker comes before an assertion\nconst id = raw as string;\n");
    write("read.py", "def read(row):\n    # The compat-ok: marker describes a transition\n    return row.name or row.legacy_name\n");
    write("data.rs", "fn read(p: *const u8) -> u8 {\n    // The SAFETY: marker goes above this block\n    unsafe { *p }\n}\n");
    const result = stage("data.ts", "read.py", "data.rs");
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /require-safety-comment/);
    assert.match(result.output, /CPL001 read\.py/);
    assert.match(result.output, /rust-undocumented-unsafe/);
});

test("complexity growth blocks body-only crossings and worsenings while allowing unchanged or improved functions", (t) => {
    const { write, git, stage, env } = fixture(t);
    const makeTs = (name: string, branches: number) =>
        `export function ${name}(x: number): number {\n` +
        Array.from({ length: branches }, (_, i) => `    if (x === ${i}) return ${i};`).join("\n") +
        "\n    return -1;\n}\n";
    const makePy = (name: string, branches: number) =>
        `def ${name}(x: int) -> int:\n` +
        Array.from({ length: branches }, (_, i) => `    if x == ${i}:\n        return ${i}`).join("\n") +
        "\n    return -1\n";

    const tsFile = write("growth.ts", makeTs("growable", 5) + "\n" + makeTs("legacyHeavy", 22));
    const pyFile = write("growth.py", makePy("growable", 5) + "\n" + makePy("legacy_heavy", 12));
    env.PI_STAGE_GUARD_WARNING_PATHS = write("../warn.json", JSON.stringify({ roots: [], files: [tsFile, pyFile] }));
    git("add", "--", "growth.ts", "growth.py");
    git("commit", "-qm", "initial functions");
    delete env.PI_STAGE_GUARD_WARNING_PATHS;

    write("growth.ts", "export const helper = () => 1;\n" + makeTs("growable", 5) + "\n" + makeTs("legacyHeavy", 21));
    write("growth.py", "HELPER = 1\n" + makePy("growable", 5) + "\n" + makePy("legacy_heavy", 11));
    const improved = stage("growth.ts", "growth.py");
    assert.equal(improved.code, 0, improved.output);
    git("commit", "-qm", "improved");

    // A parameter with a default would itself increase cyclomatic complexity.
    write(
        "growth.ts",
        "export const helper = () => 1;\n" + makeTs("growable", 5) + "\n" +
            makeTs("legacyHeavy", 21).replace("(x: number)", "(x: number, _tag?: number)"),
    );
    const declEdit = stage("growth.ts");
    assert.equal(declEdit.code, 0, declEdit.output);
    git("commit", "-qm", "decl edit");

    write(
        "growth.ts",
        "export const helper = () => 1;\n" + makeTs("growable", 21) + "\n" +
            makeTs("legacyHeavy", 21).replace("(x: number)", "(x: number, _tag?: number)"),
    );
    write("growth.py", "HELPER = 1\n" + makePy("growable", 12) + "\n" + makePy("legacy_heavy", 11));
    const crossed = stage("growth.ts", "growth.py");
    assert.equal(crossed.code, 1, crossed.output);
    assert.match(crossed.output, /growth\.ts:2\t.*complexity/);
    assert.match(crossed.output, /growth\.py:2\t.*C901/);

    write(
        "growth.ts",
        "export const helper = () => 1;\n" + makeTs("growable", 5) + "\n" +
            makeTs("legacyHeavy", 22).replace("(x: number)", "(x: number, _tag?: number)"),
    );
    write("growth.py", "HELPER = 1\n" + makePy("growable", 5) + "\n" + makePy("legacy_heavy", 12));
    const worsened = stage("growth.ts", "growth.py");
    assert.equal(worsened.code, 1, worsened.output);
    assert.match(worsened.output, /growth\.ts:11\t.*complexity/);
    assert.match(worsened.output, /growth\.py:15\t.*C901/);
});

test("complexity growth handles inserted callbacks, nested functions, and renames", (t) => {
    const { write, git, stage, env } = fixture(t);
    const anonHeavy = (branches: number) =>
        "export const handlers = [\n    (x: number): number => {\n" +
        Array.from({ length: branches }, (_, i) => `        if (x === ${i}) return ${i};`).join("\n") +
        "\n        return -1;\n    },\n];\n";
    const nestedOuter = (innerBranches: number) =>
        "export function outer(items: number[]): number[] {\n" +
        "    return items.map((x) => {\n" +
        Array.from({ length: innerBranches }, (_, i) => `        if (x === ${i}) return ${i};`).join("\n") +
        "\n        return -1;\n    });\n}\n";

    const cbFile = write("callbacks.ts", anonHeavy(21));
    const nestFile = write("nested.ts", nestedOuter(5));
    env.PI_STAGE_GUARD_WARNING_PATHS = write("../warn2.json", JSON.stringify({ roots: [], files: [cbFile, nestFile] }));
    git("add", "--", "callbacks.ts", "nested.ts");
    git("commit", "-qm", "base callbacks and nested");
    delete env.PI_STAGE_GUARD_WARNING_PATHS;

    // The existing callback shifts down but keeps its score.
    write(
        "callbacks.ts",
        "export const handlers = [\n    (x: number): number => x + 1,\n    (x: number): number => {\n" +
            Array.from({ length: 21 }, (_, i) => `        if (x === ${i}) return ${i};`).join("\n") +
            "\n        return -1;\n    },\n];\n",
    );
    const insertedCb = stage("callbacks.ts");
    assert.equal(insertedCb.code, 0, insertedCb.output);
    git("commit", "-qm", "inserted callback");

    write("nested.ts", nestedOuter(21));
    const nestedGrowth = stage("nested.ts");
    assert.equal(nestedGrowth.code, 1, nestedGrowth.output);
    assert.match(nestedGrowth.output, /nested\.ts:2\t.*complexity/);

    git("mv", "callbacks.ts", "handlers.ts");
    git("reset", "-q", "HEAD", "--", "callbacks.ts", "handlers.ts");
    const renamedOk = stage("callbacks.ts", "handlers.ts");
    assert.equal(renamedOk.code, 0, renamedOk.output);
    git("commit", "-qm", "renamed");

    write(
        "handlers.ts",
        "export const handlers = [\n    (x: number): number => x + 1,\n    (x: number): number => {\n" +
            Array.from({ length: 22 }, (_, i) => `        if (x === ${i}) return ${i};`).join("\n") +
            "\n        return -1;\n    },\n];\n",
    );
    const renamedWorse = stage("handlers.ts");
    assert.equal(renamedWorse.code, 1, renamedWorse.output);
    assert.match(renamedWorse.output, /handlers\.ts:3\t.*complexity/);
});

test("doctor reports per-language readiness and fails on missing optional tools only with --all", (t) => {
    const { dir, env, run, write } = fixture(t);
    const fakeBin = join(dir, "bin");
    const realGit = "/usr/bin/git";
    const nodePath = process.execPath;
    write("../bin/placeholder", "");
    symlinkSync(realGit, join(fakeBin, "git"));
    symlinkSync(nodePath, join(fakeBin, "node"));
    chmodSync(fakeBin, 0o755);
    env.PATH = fakeBin;

    const coreOnly = run(process.execPath, cli, "--doctor");
    assert.equal(coreOnly.code, 0, coreOnly.output);
    assert.match(coreOnly.output, /core \(git\): ready/);
    assert.match(coreOnly.output, /go: missing/);

    const strictAll = run(process.execPath, cli, "--doctor", "--all");
    assert.equal(strictAll.code, 2, strictAll.output);
});

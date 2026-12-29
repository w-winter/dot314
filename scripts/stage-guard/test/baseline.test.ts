import assert from "node:assert/strict";
import test from "node:test";
import { fixture, scan } from "./repo.ts";

test("rejects speculative defaults and version branches, but accepts explained compatibility", (t) => {
    const { write, stage, staged } = fixture(t);
    write("job.py", 'def read(data):\n    return data.get("name") or data.get("old_name")\n');
    write("job.ts", 'if (payload.version === "v1") { normalize(payload); }\n');
    const invalid = stage("job.py", "job.ts");
    assert.equal(invalid.code, 1, invalid.output);
    assert.match(invalid.output, /CPL001 job.py:2/);
    assert.match(invalid.output, /CPL002 job.ts:1/);
    assert.equal(staged(), "");

    write(
        "job.py",
        'def read(data):\n    # compat-ok: read persisted pre-v2 jobs\n    return data.get("name") or data.get("old_name")\n',
    );
    const accepted = stage("job.py");
    assert.equal(accepted.code, 0, accepted.output);
    assert.equal(staged(), "job.py\0");
});

test("uses typed lint for both project and standalone files", (t) => {
    const { stage, write, staged } = fixture(t);
    write("src/tsconfig.eslint.json", '{"compilerOptions":{"strict":true}}');
    const sample = 'export function read(input: string) { return input ?? "empty"; }\n';
    write("src/data.tsx", sample);
    write("standalone.ts", sample);
    const result = stage("src/data.tsx", "standalone.ts");
    assert.equal(result.code, 1, result.output);
    for (const file of ["src/data.tsx", "standalone.ts"]) {
        const line = result.output.split("\n").find((row) => row.includes(file + ":1:"));
        assert.ok(line?.includes("@typescript-eslint/no-unnecessary-condition"), result.output);
    }
    assert.equal(staged(), "");
});

test("slop-scan, all six JS/TS suffixes and both complexity checks contribute independently", (t) => {
    const { write, stage, staged } = fixture(t);
    write("catch.js", "export function read() {\n  try { return fetchRows(); } catch { }\n}\n");
    write("argument.ts", "export function read(input: unknown) { return input; }\n");
    write("lookup.jsx", "export const lookup = (source, key) => Reflect.get(source, key);\n");
    write("dispatch.mjs", "export const call = (fn, args) => Reflect.apply(fn, null, args);\n");
    write("model.tsx", "export type Name = unknown;\n");
    write("branch.cjs", "function branch(x) {\n" + "  if (x) return 1;\n".repeat(21) + "}\n");
    const result = stage("catch.js", "argument.ts", "lookup.jsx", "dispatch.mjs", "model.tsx", "branch.cjs");
    assert.equal(result.code, 1, result.output);
    for (
        const diagnostic of [
            "catch.js:2\tstrong\tdefensive.empty-catch",
            "argument.ts:1\terror\tanti-slop(no-unknown-parameters)",
            "lookup.jsx:1\terror\tanti-slop(no-reflect-get)",
            "dispatch.mjs:1\terror\tanti-slop(no-reflect-apply)",
            "model.tsx:1\terror\tanti-slop(no-unknown-type-aliases)",
            "branch.cjs:1\terror\teslint(complexity)",
            "branch.cjs:1\terror\tsonarjs(cognitive-complexity)",
        ]
    ) assert.ok(result.output.includes(diagnostic), result.output);
    assert.equal(staged(), "");
});

test("slop-scan compares new functions to unchanged files but reports only the staged line", (t) => {
    const { write, stage, git } = fixture(t);
    const source = [
        "export function resolveVariable(source, identifier) {",
        "  let scope = source.getScope(identifier);",
        "  while (scope !== null) {",
        "    const variable = scope.set.get(identifier.name);",
        "    if (variable !== undefined) return variable;",
        "    scope = scope.upper;",
        "  }",
        "  return null;",
        "}",
    ].join("\n");
    write("first.js", source);
    write("second.js", source);
    git("add", "--", "first.js", "second.js");
    git("commit", "-qm", "helpers");
    write("third.js", source);
    const result = stage("third.js");
    assert.equal(result.code, 1, result.output);
    assert.ok(result.output.includes("third.js:1\tmedium\tstructure.duplicate-function-signatures"), result.output);
    assert.doesNotMatch(result.output, /first.js|second.js/);
});

test("the curated anti-slop rule set is active in the staging path", (t) => {
    const { write, stage } = fixture(t);
    write(
        "checks.ts",
        [
            "const forced = payload as unknown as string;",
            "const result = { ...(condition ? { value } : {}) };",
            "const widened: unknown = { value };",
            "vi.mock('./module');",
            "function accept(value: object) {}",
            "Reflect.apply(fn, null, args);",
            "Reflect.get(target, key);",
            "const label = typeof payload;",
            "const shapeOfItem = 1;",
            "function take(input: unknown) {}",
            "function read(): unknown { return payload; }",
            "type Unparsed = unknown;",
            "type Items = Record<string, unknown>;",
            "const source = { id: 'a' }; const copy: unknown = source; const parsed = copy as { id: string };",
        ].join("\n"),
    );
    const result = stage("checks.ts");
    assert.equal(result.code, 1, result.output);
    const rules: [number, string][] = [
        [1, "no-chained-type-assertions"],
        [2, "no-conditional-empty-object-spread"],
        [3, "no-known-value-widening"],
        [4, "no-module-mocking"],
        [5, "no-object-parameters"],
        [6, "no-reflect-apply"],
        [7, "no-reflect-get"],
        [10, "no-unknown-parameters"],
        [11, "no-unknown-returns"],
        [12, "no-unknown-type-aliases"],
        [13, "no-unsafe-dictionary-type"],
        [14, "no-widen-then-assert"],
    ];
    for (const [line, rule] of rules) {
        const row = "checks.ts:" + line + "\terror\tanti-slop(" + rule + ")";
        assert.ok(result.output.includes(row), row + "\n" + result.output);
    }
    assert.match(result.output, /checks\.ts:8:.*stage-guard\/no-runtime-typeof/);
    assert.match(result.output, /checks.ts:1\terror\tanti-slop\(require-safety-comment-for-type-assertion\)/);
});

test("native analyzers block regardless of their severity labels", (t) => {
    const { write, stage, staged } = fixture(t);
    for (const shell of ["sh", "bash", "ksh"]) write("test." + shell, "#!/bin/sh\necho $1\n");
    write("test.py", "def branch(x):\n" + "    if x: return 1\n".repeat(11));
    write("test.swift", "let x = Optional(1)!\n");
    const result = stage("test.py", "test.sh", "test.bash", "test.ksh", "test.swift");
    assert.equal(result.code, 1, result.output);
    for (const file of ["test.sh", "test.bash", "test.ksh"]) {
        assert.ok(result.output.includes(file + ":2\tinfo\tSC2086"), result.output);
    }
    assert.ok(result.output.includes("test.py:1\terror\tC901"), result.output);
    assert.ok(result.output.includes("test.swift:1\twarning\tforce_unwrapping"), result.output);
    assert.equal(staged(), "");
});

const COMPLEX_SAMPLES = [
    {
        file: "sample.go",
        header: "package sample\nfunc read(x int) int {\n",
        cond: "if x > 0 {\n",
        ret: "return x\n",
        flat: "if x > 0 { return x }\n",
        zero: "return 0\n",
    },
    {
        file: "sample.rs",
        header: "pub fn read(x: i32) -> i32 {\n",
        cond: "if x > 0 {\n",
        ret: "return x;\n",
        flat: "if x > 0 { return x; }\n",
        zero: "0\n",
    },
    {
        file: "sample.swift",
        header: "func read(_ input: Int) -> Int {\n",
        cond: "if input > 0 {\n",
        ret: "return input\n",
        flat: "if input > 0 { return input }\n",
        zero: "return 0\n",
    },
];

test("cccc cognitive tiers apply to Python, Swift, Go and Rust; body-only growth and cyclomatic errors block", (t) => {
    const { write, stage, staged, git, run } = fixture(t);
    write("go.mod", "module example.com/sample\n\ngo 1.24\n");
    write(
        "sample.py",
        "def read(x):\n" + Array.from({ length: 6 }, (_, i) => "    ".repeat(i + 1) + "if x:\n").join("") +
            "    ".repeat(7) + "return x\n",
    );
    for (const s of COMPLEX_SAMPLES) {
        write(s.file, s.header + s.cond.repeat(6) + s.ret + "}\n".repeat(6) + s.zero + "}\n");
    }
    const warning = stage("go.mod", "sample.py", "sample.swift", "sample.go", "sample.rs");
    assert.equal(warning.code, 0, warning.output);
    for (const location of ["sample.py:1", "sample.swift:1", "sample.go:2", "sample.rs:1"]) {
        assert.ok(warning.output.includes(location + "\twarning\tcccc(cognitive-complexity)"), warning.output);
    }
    git("commit", "-qm", "existing functions");
    for (const s of COMPLEX_SAMPLES.slice(0, 2)) {
        write(s.file, s.header + s.flat.repeat(26) + s.zero + "}\n");
    }
    const body = stage("sample.go", "sample.rs");
    assert.equal(body.code, 1, body.output);
    assert.equal(staged(), "");
    for (const metric of ["cyclomatic", "cognitive"]) {
        for (const location of ["sample.go:2", "sample.rs:1"]) {
            assert.ok(body.output.includes(location + "\terror\tcccc(" + metric + "-complexity)"), body.output);
        }
    }
    const whole = run(scan, "--whole-file", "--", "sample.go", "sample.rs");
    assert.equal(whole.code, 1, whole.output);
});

test("staging restrictions preserve existing staged and unstaged work", (t) => {
    const { git, stage, staged, write } = fixture(t);
    write("note.md", "one\n");
    git("add", "--", "note.md");
    write("note.md", "two\n");
    write("bad.py", 'if hasattr(payload, "old_field"):\n    pass\n');
    assert.equal(stage(".").code, 2);
    assert.equal(stage("note.md").code, 2);
    assert.equal(stage("bad.py").code, 1);
    assert.equal(staged(), "note.md\0");
    assert.equal(git("show", ":note.md"), "one");
    assert.match(git("diff", "--", "note.md"), /\+two/);
});

import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { cli, fixture } from "./repo.ts";

test("only code counts, including expressions after URL and hash literals", (t) => {
    const { write, run } = fixture(t);
    write(
        "example.py",
        [
            'message = "use legacy_name or current_name"',
            'value = "#" + (item.name or item.legacy_name)',
            'if hasattr(job, "old_field"): pass',
            "# compat-ok: soon",
            "value = item.name or item.legacy_name",
            'value = data.get("count") or 0',
            "if previous_window is not None: pass",
        ].join("\n"),
    );
    write(
        "example.ts",
        [
            'const example = "item.name ?? item.legacyName";',
            'const url = "https://example.test/" + (data.name ?? data.legacyName);',
            "const v = data.name ??",
            "  data.legacyName;",
            'const text = "compat-ok: this is not a comment";',
            "const w = x.name ?? x.legacyName;",
            "// compat-ok: read persisted pre-v2 jobs",
            "const z = x.name ?? x.legacyName;",
            "const name = newName || oldName;",
            "const previous = oldText.length > 10 ? oldText.slice(0, 10) : oldText;",
            'const literal = "#"; // data.name ?? data.legacyName',
            'const run = () => { const shim = getGit(); call(data.name ?? ""); };',
            "item.name ??= item.legacyName;",
            "item.name ||= item.legacyName;",
            "const selected = useNew ? newName : oldName;",
        ].join("\n"),
    );
    const result = run(process.execPath, cli, "canonical", "example.py", "example.ts");
    assert.equal(result.code, 1, result.output);
    const lines = result.output.match(/CPL00[12] example\.(?:ts|py):\d+/g);
    assert.deepEqual(lines, [
        "CPL001 example.py:2",
        "CPL002 example.py:3",
        "CPL001 example.py:5",
        "CPL001 example.ts:2",
        "CPL001 example.ts:3",
        "CPL001 example.ts:6",
        "CPL001 example.ts:9",
        "CPL001 example.ts:13",
        "CPL001 example.ts:14",
        "CPL001 example.ts:15",
        "CPL002 example.ts:15",
    ]);
});

test("compatibility evidence belongs to the expression, its target, or a direct branch result", (t) => {
    const { write, run } = fixture(t);
    write(
        "options.ts",
        [
            'const options = { adapter: transport, name: item.name ?? "default" };',
            'const log = (user: User) => debug("mode=" + (user.mode ?? "legacy"));',
            "if (!input) return fallback;",
            'const row = {fallbackLineNumber: oldNumber !== null ? String(oldNumber) : ""};',
            "function parseDiff(fallbackFilePath?: string, compact = false): ParsedDiff { return parse(); }",
            "const entry = { ...(fallbackModel ? { fallbackModel } : {}), ...(effort ? { effort } : {}) };",
            'debug("fallback: " + (sameMessage ? "same" : ""));',
        ].join("\n"),
    );
    write("options.py", 'options = {"legacy": record, "name": item.name or "default"}\n');
    const result = run(process.execPath, cli, "canonical", "options.ts", "options.py");
    assert.equal(result.code, 1, result.output);
    assert.doesNotMatch(result.output, /options.py|options.ts:(1|5|7):/);
    assert.match(result.output, /CPL001 options.ts:2:/);
    assert.match(result.output, /CPL002 options.ts:3:/);
    assert.match(result.output, /CPL001 options.ts:4:/);
    assert.match(result.output, /CPL002 options.ts:4:/);
});

test("per-repository keywords and reasoned suppressions apply to both languages", (t) => {
    const { write, run } = fixture(t);
    write("canonical-path-lint.json", JSON.stringify({ compat_keywords: ["legacy"], suppression_prefix: "why:" }));
    write("src/job.py", "if self.fallback: pass\nif legacy_mode: pass\n");
    write("src/job.ts", "if (fallback) run();\n// why: support persisted jobs\nif (legacyMode) run();\n");
    write("src/tests/fixture.py", "if legacy_mode: pass\n");
    const result = run(process.execPath, cli, "canonical", "src");
    assert.equal(result.code, 1);
    assert.match(result.output, /CPL002 src\/job.py:2/);
    assert.doesNotMatch(result.output, /job.ts|fixture.py|job.py:1/);
    assert.match(result.output, /why:/);
});

test("non-strict projects retain changed-line enforcement and explain the compiler limitation", (t) => {
    const { write, stage, git } = fixture(t);
    write("tsconfig.json", '{"compilerOptions":{"strict":false}}');
    write("file.ts", "export const someNumber = 3;\n");
    const result = stage("file.ts", "tsconfig.json");
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /strictNullChecks/);
    git("commit", "-qm", "non-strict project");
    write("file.ts", "export const someNumber = 3;\nif (true) doWork();\n");
    const next = stage("file.ts");
    assert.equal(next.code, 1, next.output);
    assert.match(next.output, /file.ts:2:.*no-unnecessary-condition/);
});

test("configured thresholds are strict and the highest severity wins once per metric", (t) => {
    const { write, dir, env, stage, git } = fixture(t);
    env.SLOP_COMPLEXITY_CONFIG = write(
        join(dir, "limits.json"),
        JSON.stringify({
            cognitive: [{ max: 25, severity: "error" }, { max: 15, severity: "warning" }],
            cyclomatic: [{ max: 20, severity: "error" }],
        }),
    );
    write("go.mod", "module example.com/example\n\ngo 1.24\n");
    git("add", "--", "go.mod");
    git("commit", "-qm", "baseline");
    for (const score of [15, 16, 25, 26]) {
        write(
            "file.go",
            "package example\nfunc read(x int) int {\n" +
                "if x > 0 {\n".repeat(5) + "return x\n" + "}\n".repeat(5) +
                "if x > 0 { return x }\n".repeat(score - 15) + "return 0\n}\n",
        );
        const result = stage("file.go");
        assert.equal(result.code, score > 25 ? 1 : 0, result.output);
        assert.equal(result.output.match(/cccc\(cognitive-complexity\)/g)?.length ?? 0, score > 15 ? 1 : 0);
        if (score > 15) assert.ok(result.output.includes(score > 25 ? "\terror\t" : "\twarning\t"));
        git("reset", "-q", "HEAD", "--", "file.go");
    }
    write(env.SLOP_COMPLEXITY_CONFIG, '{"cognitive":[],"cyclomatic":[]}');
    assert.equal(stage("file.go").code, 2);
});

test("whole-file checks catch pre-existing issues while diff mode checks only edits", (t) => {
    const { write, git, env, run, stage } = fixture(t);
    const original = "const item = data.name ?? data.legacyName;\n";
    env.PI_STAGE_GUARD_WARNING_PATHS = write(
        "../policy.json",
        JSON.stringify({ roots: [], files: [write("item.ts", original)] }),
    );
    git("add", "--", "item.ts");
    git("commit", "-qm", "old code");
    delete env.PI_STAGE_GUARD_WARNING_PATHS;
    write("item.ts", original + "export const count = 1;\n");
    env.PI_STAGE_GUARD_SCOPE = "whole-file";
    const whole = stage("item.ts");
    assert.equal(whole.code, 1, whole.output);
    assert.match(whole.output, /CPL001/);
    env.PI_STAGE_GUARD_SCOPE = "changed-lines";
    git("add", "--", "item.ts");
    git("commit", "-qm", "edit only");
    write("item.ts", "export const count = 2;\n");
    const historical = run(process.execPath, cli, "canonical", "--base", "HEAD^", "--whole-file");
    assert.equal(historical.code, 1, historical.output);
    assert.match(historical.output, /CPL001/);
});

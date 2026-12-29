import assert from "node:assert/strict";
import test from "node:test";
import { cli, fixture } from "./repo.ts";

test("canonical checks see wrappers and named arguments, without borrowing evidence from siblings", (t) => {
    const { run, write } = fixture(t);
    write(
        "wrapped.ts",
        [
            "const legacyName = (payload.name ?? payload.title) as string;",
            'const legacyId = String(payload.id ?? "");',
            "const legacyUser = await load(payload.user ?? guest);",
            "const client = createLegacyClient(options ?? {});",
            "const fallbackUrl = (config.url ?? other)!;",
            "this.legacyMode = Boolean(env.mode || flag);",
            "const row = { adapter: other, name: String(a ?? b) };",
        ].join("\n"),
    );
    write(
        "wrapped.py",
        [
            "user = User(legacy_name=record.name or record.title)",
            'data = {"legacy_id": record.id or record.uid}',
            "client = make_legacy_client(options or {})",
            "if not value: return_value = legacy_default",
            "result = legacy_wrap(a if ready else b)",
            'plain = {"legacy": record, "name": item.name or "default"}',
            "User(legacy_name=record.name or record.title)",
        ].join("\n"),
    );
    const result = run(process.execPath, cli, "canonical", "wrapped.ts", "wrapped.py");
    assert.equal(result.code, 1, result.output);
    const findings = result.output.match(/CPL00[12] wrapped\.\w+:\d+/g);
    assert.deepEqual(findings, [
        "CPL001 wrapped.py:1",
        "CPL001 wrapped.py:2",
        "CPL001 wrapped.py:3",
        "CPL002 wrapped.py:4",
        "CPL001 wrapped.py:5",
        "CPL002 wrapped.py:5",
        "CPL001 wrapped.py:7",
        "CPL001 wrapped.ts:1",
        "CPL001 wrapped.ts:2",
        "CPL001 wrapped.ts:3",
        "CPL001 wrapped.ts:4",
        "CPL001 wrapped.ts:5",
        "CPL001 wrapped.ts:6",
    ]);
});

test("compatibility checks follow branch results, receivers and parameter defaults", (t) => {
    const { run, write } = fixture(t);
    write("read.ts", [
        "if (!row.name) row.name = row.legacyName;",
        "if (!row.name) { return row.legacyName; }",
        "const legacyUrl = (input.url ?? other).trim();",
        "const legacyOptions = { name: row.name ?? other };",
        "if (ready) { log(legacyName); return row.name; }",
        "const text = (input.url ?? other).replace(legacyUrl, nextUrl);",
        'if (waiting) { return { summary: "old pending", count: 0 }; }',
        'if (hasHistory) { events = [{ id: "previous-compaction" }]; }',
        "if (!row.name) { return { name: row.legacyName }; }",
        'if (!version) { return { version: "v1" }; }',
        "if (!row.name) return { legacyName: row.id };",
        'if (!version) return { version: "schema-v1" };',
        "if (format === 1) return { [schema.legacyName]: false };",
        'if (format === 1) return { field: "old_user_id" };',
        "if (!row.name) return { legacyName: false, other: 1 };",
        'if (!row.name) return [{ field: "old_user_id" }];',
        'if (!row.name) return [{ schema: "v1" }];',
        'if (!row.name) return { label: "v1 record" };',
        "if (!row.name) return newName ?? oldName;",
        'if (!row.name) return { field: "old user id", required: true };',
        "if (!row.name) return { useLegacyName: false, other: 1 };",
        'if (format === 1) return [{ field: "old-user-id" }];',
    ].join("\n"));
    write("read.py", [
        'def read(api_url=os.getenv("API_URL") or os.getenv("LEGACY_URL")):',
        "    return api_url",
        "def choose(*, legacy_path=path or backup, label=name or title):",
        "    return label",
    ].join("\n"));
    const result = run(process.execPath, cli, "canonical", "read.ts", "read.py");
    assert.deepEqual(result.output.match(/CPL00[12] read\.\w+:\d+/g), [
        "CPL001 read.py:1",
        "CPL001 read.py:3",
        "CPL002 read.ts:1",
        "CPL002 read.ts:2",
        "CPL001 read.ts:3",
        "CPL001 read.ts:4",
        "CPL002 read.ts:7",
        "CPL002 read.ts:8",
        "CPL002 read.ts:9",
        "CPL002 read.ts:10",
        "CPL002 read.ts:11",
        "CPL002 read.ts:12",
        "CPL002 read.ts:13",
        "CPL002 read.ts:14",
        "CPL002 read.ts:15",
        "CPL002 read.ts:16",
        "CPL002 read.ts:17",
        "CPL002 read.ts:18",
        "CPL001 read.ts:19",
        "CPL002 read.ts:19",
        "CPL002 read.ts:20",
        "CPL002 read.ts:21",
        "CPL002 read.ts:22",
    ]);
});

test("a guarded remap combines the tested name with a default on a changed return line", (t) => {
    const { write, git, run } = fixture(t);
    const path = "test/label.test.ts";
    const source = [
        'if (profile.newName == null) return profile.oldName ?? "";',
        "if (profile.newName == null) {",
        '  return profile.displayName || "";',
        "}",
    ].join("\n");
    write(path, source);
    git("update-index", "--add", "--", path);
    write(path, source.replace("displayName", "oldName"));
    const check = (...args: string[]) => run(process.execPath, cli, "canonical", ...args, path);
    const whole = check();
    assert.deepEqual(whole.output.match(/CPL002 \S+:\d+:/g), [
        "CPL002 test/label.test.ts:1:",
        "CPL002 test/label.test.ts:2:",
    ]);
    const diff = check("--changed-lines");
    assert.equal(diff.code, 1, diff.output);
    assert.deepEqual(diff.output.match(/CPL002 \S+:\d+:/g), ["CPL002 test/label.test.ts:2:"]);
});

test("editing only a guarded assignment still checks the compatibility branch", (t) => {
    const { write, git, stage } = fixture(t);
    write("read.ts", "if (!row.name) {\n  row.name = row.displayName;\n}\n");
    git("add", "--", "read.ts");
    git("commit", "-qm", "base");
    write("read.ts", "if (!row.name) {\n  row.name = row.legacyName;\n}\n");
    const result = stage("read.ts");
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /CPL002 read.ts/);
    write("read.ts", [
        "if (!row.name) {",
        "  // compat-ok: read persisted job records",
        "  row.name = row.legacyName;",
        "}",
    ].join("\n"));
    const explained = stage("read.ts");
    assert.equal(explained.code, 0, explained.output);
});

test("an unchanged compatibility branch ignores edited comments and unrelated return fields", (t) => {
    const { run, write, git } = fixture(t);
    const original = [
        'if (record.version === "v1") {',
        "  return true;",
        "}",
        "if (record.name) {",
        "  return {",
        "    name: record.legacyName,",
        "    count: 1,",
        "  };",
        "}",
    ].join("\n");
    write("read.ts", original);
    git("update-index", "--add", "--", "read.ts");
    write("read.ts", original.replace("return true", "// Explain the output.\n  return true").replace("count: 1", "count: 2"));
    const result = run(process.execPath, cli, "canonical", "--changed-lines", "read.ts");
    assert.equal(result.code, 0, result.output);
});

test("a new default line counts when its property or assignment target supplies the remapped name", (t) => {
    const { run, write, git } = fixture(t);
    const original = [
        "if (data.newName == null) {",
        "  return {",
        "    oldName: data.displayName",
        "  };",
        "}",
        "if (data.newName == null) {",
        "  data.oldName = data.displayName",
        "}",
        "if (data.newName == null) {",
        "  return { [schema.oldName]: data.displayName",
        "  };",
        "}",
    ].join("\n");
    write("read.ts", original);
    git("update-index", "--add", "--", "read.ts");
    const check = (scope: string) => run(process.execPath, cli, "canonical", scope, "read.ts");
    assert.equal(check("--whole-file").code, 0);
    write("read.ts", original.replaceAll("data.displayName", 'data.displayName\n      ?? "Anonymous"'));
    for (const scope of ["--changed-lines", "--whole-file"]) {
        const result = check(scope);
        assert.equal(result.code, 1, result.output);
        assert.deepEqual(result.output.match(/CPL002 read.ts:\d+:/g), [
            "CPL002 read.ts:1:",
            "CPL002 read.ts:7:",
            "CPL002 read.ts:11:",
        ]);
    }
});

test("editing an unrelated default leaves an unchanged remap out of scope", (t) => {
    const { run, write, git } = fixture(t);
    const original = [
        "if (data.newName ?? data.oldName) {",
        "  return {",
        "    active: true,",
        "    count: data.count ?? 41,",
        "  };",
        "}",
    ].join("\n");
    write("read.ts", original);
    git("update-index", "--add", "--", "read.ts");
    write("read.ts", original.replace("41", "42"));
    const result = run(process.execPath, cli, "canonical", "--changed-lines", "read.ts");
    assert.equal(result.code, 0, result.output);
});

test("a reason for a sibling default cannot suppress a remap or a changed version tag", (t) => {
    const { run, write, git } = fixture(t);
    const original = [
        "if (data.newName == null) {",
        "  return {",
        "    name: data.oldName",
        '      ?? "",',
        '    format: "current",',
        "    // compat-ok: support historic empty counts",
        "    count: data.count ?? 42,",
        "  };",
        "}",
    ].join("\n");
    write("read.ts", original);
    git("update-index", "--add", "--", "read.ts");
    for (const edit of [original.replace("current", "v1"), original.replace("??", "||")]) {
        write("read.ts", edit);
        const result = run(process.execPath, cli, "canonical", "--changed-lines", "read.ts");
        assert.equal(result.code, 1, result.output);
        assert.match(result.output, /CPL002 read.ts:1:/);
    }
});

test("dot directories and fnmatch-style patterns retain coverage", (t) => {
    const { run, write } = fixture(t);
    write(".github/scripts/job.ts", "const value = data.id ?? data.legacyId;\n");
    write(".github/scripts/job.py", "value = data.id or data.legacy_id\n");
    write("src/deep/job.ts", "const value = data.id ?? data.legacyId;\n");
    const defaults = run(process.execPath, cli, "canonical", "--all");
    assert.match(defaults.output, /CPL001 .github\/scripts\/job.ts/);
    assert.match(defaults.output, /CPL001 .github\/scripts\/job.py/);
    write("canonical-path-lint.json", '{"include":["src/*.ts"]}');
    const custom = run(process.execPath, cli, "canonical", "--all");
    assert.match(custom.output, /CPL001 src\/deep\/job.ts/);
    assert.doesNotMatch(custom.output, /.github/);
});

test("a reason above a wrapped statement applies to the expression, not to the next statement", (t) => {
    const { write, run } = fixture(t);
    write(
        "job.ts",
        "// compat-ok: read persisted job records\nconst first =\n  x.id ?? x.legacyId;\nconst next = x.id ?? x.legacyId;\n",
    );
    write(
        "job.py",
        "# compat-ok: read persisted job records\nfirst = (\n    x.id or x.legacy_id\n)\nnext_value = x.id or x.legacy_id\n",
    );
    const result = run(process.execPath, cli, "canonical", "job.ts", "job.py");
    assert.deepEqual(result.output.match(/CPL001 job\.\w+:\d+/g), ["CPL001 job.py:5", "CPL001 job.ts:4"]);
});

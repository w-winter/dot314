import assert from "node:assert/strict";
import { chmodSync, readdirSync, readFileSync, renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { cli, fixture, scan, shim } from "./repo.ts";

const badShell = "#!/bin/sh\necho $1\n";

test("the Git shim delegates help and read-only commands without running the guard", (t) => {
    const { dir, env, run, git } = fixture(t);
    env.PI_STAGE_GUARD_WARNING_PATHS = join(dir, "absent");
    assert.match(run(shim).output, /usage: git/);
    assert.equal(git("-c", "color.ui=false", "status", "--short", "--", "add"), "");
});

test("Git global options and subdirectories route add through the guard", (t) => {
    const { write, run, repo, staged } = fixture(t);
    write("src/reject.py", 'value = data.get("name") or data.get("old_name")\n');
    const result = run(shim, "-C", repo, "-c", "color.ui=false", "-C", "src", "add", "--", "reject.py");
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /CPL001 src\/reject.py:1/);
    assert.equal(run(shim, "-C", repo, "add", "-A").code, 2);
    assert.equal(run(shim, "add", "--", "./").code, 2);
    assert.equal(run(shim, "add", "--", "*").code, 2);
    assert.equal(staged(), "");
});

test("only an alternate index can use unrestricted staging", (t) => {
    const { dir, env, run, git, write, staged } = fixture(t);
    write("src/other.py", "x = 1\n");
    env.GIT_INDEX_FILE = join(dir, "snapshot");
    git("-C", "src", "add", "-A");
    assert.equal(staged(), "src/other.py\0");
    env.GIT_INDEX_FILE = ".git/index";
    assert.equal(run(shim, "add", "-A").code, 2);
    assert.equal(staged(), "");
});

test("paths are literal, including whitespace, quotes, dashes and non-ASCII characters", (t) => {
    const { write, stage, staged, git } = fixture(t);
    const files = ["file name.sh", "démon.sh", "nest/a\tb.sh", 'say"hi.sh', "a\nb.sh", "[1].sh"];
    for (const file of files) write(file, badShell);
    const result = stage(...files);
    assert.equal(result.code, 1, result.output);
    assert.equal(result.output.match(/SC2086/g)?.length, files.length, result.output);
    assert.equal(staged(), "");
    write("-demo.py", "value = 1\n");
    git("add", "--", "-demo.py");
    assert.equal(staged(), "-demo.py\0");
});

test("staged and revision checks read the selected blobs, not later edits", (t) => {
    const { write, git, run, stage, staged } = fixture(t);
    const file = write("script.sh", "#!/bin/sh\necho ok\n");
    git("add", "--", "script.sh");
    write("script.sh", badShell);
    assert.equal(run(scan, "--staged").code, 0);
    git("commit", "-qm", "good");
    const result = stage("script.sh");
    assert.equal(result.code, 1, result.output);
    assert.equal(staged(), "");
    assert.equal(readFileSync(file, "utf8"), badShell);
    unlinkSync(file);
    git("add", "--", "script.sh");
    assert.equal(staged(), "script.sh\0");
});

test("a rename keeps unchanged lines out of the diff without hiding new violations", (t) => {
    const { write, git, repo, env, stage, run } = fixture(t);
    const body = badShell + "# one\n# two\n# three\n";
    const old = write("old.sh", body);
    env.PI_STAGE_GUARD_WARNING_PATHS = write("../paths.json", JSON.stringify({ files: [old], roots: [] }));
    git("add", "--", "old.sh");
    git("commit", "-qm", "existing script");
    delete env.PI_STAGE_GUARD_WARNING_PATHS;
    renameSync(old, join(repo, "new.sh"));
    write("new.sh", body + "echo $2\n");
    const blocked = stage("old.sh", "new.sh");
    assert.equal(blocked.code, 1, blocked.output);
    assert.match(blocked.output, /new.sh:6/);
    assert.doesNotMatch(blocked.output, /new.sh:2/);
    write("new.sh", body);
    git("add", "--", "old.sh", "new.sh");
    assert.equal(run(scan, "--staged").code, 0);
    assert.equal(run(scan, "--staged", "--whole-file").code, 1);
});

test("renames check unchanged lines only for newly applicable analyzers", (t) => {
    const { write, git, repo, stage, env } = fixture(t);
    const note = write("note.txt", "const value = data.name ?? data.legacyName;\n");
    const script = write("script.js", 'Reflect.get(data, "x");\nexport const text = "value".trim() ?? "";\n');
    const excluded = write("tests/item.ts", "const name = row.id ?? row.legacyId;\n");
    env.PI_STAGE_GUARD_WARNING_PATHS = write("../paths.json", JSON.stringify({ files: [script], roots: [] }));
    git("add", "--", "note.txt", "script.js", "tests/item.ts");
    git("commit", "-qm", "before renames");
    delete env.PI_STAGE_GUARD_WARNING_PATHS;
    renameSync(note, join(repo, "note.ts"));
    renameSync(script, join(repo, "script.ts"));
    renameSync(excluded, join(repo, "item.ts"));
    const result = stage("note.txt", "note.ts", "script.js", "script.ts", "tests/item.ts", "item.ts");
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /CPL001 note.ts:1/);
    assert.match(result.output, /CPL001 item.ts:1/);
    assert.match(result.output, /script.ts:2:.*no-unnecessary-condition/);
    assert.doesNotMatch(result.output, /no-reflect-get/);
});

test("renaming out of scanner exclusions enables only the newly applicable checks", (t) => {
    const { write, stage, repo, git, env } = fixture(t);
    write(".gitattributes", "output.js linguist-generated\n");
    write(".gitignore", "excluded.js\n");
    const paths = ["task.generated.js", "output.js", "plain.js", ".config/view.generated.js", "excluded.js"];
    const files = paths.map((path, i) =>
        write(path, "export function read" + i + "() {\n  try { return fetchRows(); } catch { return null; }\n}\n")
    );
    env.PI_STAGE_GUARD_WARNING_PATHS = write("../paths.json", JSON.stringify({ files: [files[2]], roots: [] }));
    git("update-index", "--add", "--", "excluded.js");
    git("add", "--", ".gitattributes", ".gitignore", ...paths.slice(0, -1));
    git("commit", "-qm", "before renames");
    delete env.PI_STAGE_GUARD_WARNING_PATHS;
    const destinations = ["task.js", "normal.js", "moved.js", ".config/view.js", "included.js"];
    files.forEach((file, i) => renameSync(file, join(repo, destinations[i])));
    write(".gitattributes", "other.js linguist-generated\n");
    write(".gitignore", "other.js\n");
    const result = stage(".gitattributes", ".gitignore", ...paths, ...destinations);
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /task.js:2.*defensive.error-obscuring/);
    assert.match(result.output, /normal.js:2.*defensive.error-obscuring/);
    assert.match(result.output, /view.js:2.*defensive.error-obscuring/);
    assert.match(result.output, /included.js:2.*defensive.error-obscuring/);
    assert.doesNotMatch(result.output, /moved.js/);
});

test("typed checks use the staged project and report project failures outside changed lines", (t) => {
    const { write, git, run, stage, staged } = fixture(t);
    write("tsconfig.json", '{"extends":"./missing.json","files":["model.ts"]}');
    write("model.ts", "export type Name = string | undefined;\n");
    write("read.ts", 'import type { Name } from "./model";\nexport const read = (x: Name) => x ?? "";\n');
    const broken = stage("tsconfig.json", "model.ts", "read.ts");
    assert.equal(broken.code, 2, broken.output);
    assert.match(broken.output, /missing\.json/i);
    assert.equal(staged(), "");
    write("tsconfig.json", '{"compilerOptions":{"strict":true},"files":["model.ts"]}');
    git("add", "--", "tsconfig.json", "model.ts", "read.ts");
    write("model.ts", "export type Name = string;\n");
    const stagedOnly = run(process.execPath, cli, "conditions", "--staged", "--changed-lines", "read.ts");
    assert.equal(stagedOnly.code, 0, stagedOnly.output);
    const working = run(process.execPath, cli, "conditions", "read.ts");
    assert.equal(working.code, 1, working.output);
    assert.match(working.output, /no-unnecessary-condition/);
});

function withShellCheck(t: TestContext, action: string) {
    const repo = fixture(t);
    const stub = repo.write(join(repo.dir, "tools/shellcheck"), "#!/bin/sh\nset -eu\n" + action + "\n");
    chmodSync(stub, 0o755);
    repo.env.PATH = join(repo.dir, "tools") + ":" + process.env.PATH;
    repo.env.TARGET = repo.write("file.sh", "#!/bin/sh\necho original\n");
    repo.env.REPO = repo.repo;
    repo.env.SHIM = shim;
    return { ...repo, target: repo.env.TARGET };
}

test("edits during analysis cannot substitute a different blob for the one checked", (t) => {
    const { git, target } = withShellCheck(t, 'echo later > "$TARGET"\ngrep -q original "$2"\necho "[]"');
    git("add", "--", "file.sh");
    assert.equal(git("show", ":file.sh"), "#!/bin/sh\necho original");
    assert.equal(readFileSync(target, "utf8"), "later\n");
});

test("disjoint index changes survive publication of the checked blob", (t) => {
    const { write, stage, staged, git } = withShellCheck(
        t,
        'if git -C "$REPO" diff --cached --quiet -- other.txt; then "$SHIM" -C "$REPO" add -- other.txt; fi\necho later > "$TARGET"\necho "[]"',
    );
    write("other.txt", "already saved\n");
    const result = stage("file.sh");
    assert.equal(result.code, 0, result.output);
    assert.equal(staged(), "file.sh\0other.txt\0");
    assert.equal(git("show", ":file.sh"), "#!/bin/sh\necho original");
});

test("a descendant cannot replace a staged file but may replace a clean committed file", (t) => {
    const { git, stage, staged, write } = fixture(t);
    const file = write("part", "saved\n");
    git("add", "--", "part");
    unlinkSync(file);
    write("part/info.md", "new\n");
    const result = stage("part/info.md");
    assert.equal(result.code, 2, result.output);
    assert.equal(git("show", ":part"), "saved");
    git("commit", "-qm", "base");
    git("add", "--", "part/info.md");
    assert.equal(staged(), "part\0part/info.md\0");
    write("part/other.md", "sibling\n");
    git("add", "--", "part/other.md");
    assert.equal(staged(), "part\0part/info.md\0part/other.md\0");
});

test("replay cannot undo a concurrent restoration of a previously deleted ancestor", (t) => {
    const { write, stage, git } = withShellCheck(t, 'git -C "$REPO" reset -q HEAD -- part\necho "[]"');
    const parent = write("part", "saved\n");
    git("add", "--", "part");
    git("commit", "-qm", "base");
    unlinkSync(parent);
    git("add", "--", "part");
    write("part/new.sh", "#!/bin/sh\necho original\n");
    const result = stage("part/new.sh");
    assert.equal(result.code, 2, result.output);
    assert.equal(git("show", ":part"), "saved");
});

test("a concurrently staged ancestor wins over an older descendant check", (t) => {
    const { write, stage, staged, git } = withShellCheck(t, [
        'if test -d "$REPO/part"; then',
        '  mv "$REPO/part" "$REPO/old"',
        '  echo competing > "$REPO/part"',
        '  "$SHIM" -C "$REPO" add -- part',
        "fi",
        'echo "[]"',
    ].join("\n"));
    write("part/new.sh", "#!/bin/sh\necho original\n");
    const result = stage("part/new.sh");
    assert.equal(result.code, 2, result.output);
    assert.equal(staged(), "part\0");
    assert.equal(git("show", ":part"), "competing");
});

test("a conflicting edit in the index wins over an older check", (t) => {
    const { stage, git } = withShellCheck(
        t,
        'echo later > "$TARGET"\ngit -C "$REPO" update-index --add -- file.sh\necho "[]"',
    );
    const result = stage("file.sh");
    assert.equal(result.code, 2, result.output);
    assert.match(result.output, /index.*changed/i);
    assert.equal(git("show", ":file.sh"), "later");
});

test("failed, killed or interrupted checks leave the real index alone", (t) => {
    for (const action of ["kill -TERM $$", "kill -TERM $PPID", "echo invalid", "echo '[]'; exit 2"]) {
        const { dir, env, stage, staged } = withShellCheck(t, action);
        env.TMPDIR = dir;
        const result = stage("file.sh");
        assert.notEqual(result.code, 0, action);
        assert.equal(staged(), "");
        assert.deepEqual(readdirSync(dir).filter((name) => name.startsWith("stage-guard-")), []);
    }
});

test("only listed paths may stage despite checker errors or findings, including in linked worktrees", (t) => {
    const { write, env, run, git, dir, repo, stage, staged } = fixture(t);
    const file = write("src/one.sh", badShell);
    write("src/two.sh", badShell);
    env.PI_STAGE_GUARD_WARNING_PATHS = write(join(dir, "policy.json"), JSON.stringify({ files: [file], roots: [] }));
    const mixed = stage("src/");
    assert.equal(mixed.code, 1, mixed.output);
    assert.match(mixed.output, /WARNING/);
    assert.equal(staged(), "");
    const warning = stage("src/one.sh");
    assert.equal(warning.code, 0, warning.output);
    assert.match(warning.output, /SC2086/);
    assert.equal(stage("src/one.sh").code, 2);
    git("commit", "-qm", "first");
    const linked = join(dir, "linked");
    git("worktree", "add", "-q", "--detach", linked);
    write(join(linked, "src/code.go"), "package example\n");
    env.SLOP_COMPLEXITY_CONFIG = join(dir, "missing.json");
    write(env.PI_STAGE_GUARD_WARNING_PATHS, JSON.stringify({ files: [], roots: [join(repo, "src")] }));
    const linkedResult = run(shim, "-C", join(linked, "src"), "add", "--", "code.go");
    assert.equal(linkedResult.code, 0, linkedResult.output);
    assert.match(linkedResult.output, /WARNING/);
    assert.match(linkedResult.output, /missing.json/);
    write("src-other/code.go", "package example\n");
    assert.equal(stage("src-other/code.go").code, 2);
    write(env.PI_STAGE_GUARD_WARNING_PATHS, '{"files":[],"roots":["relative"]}');
    write("readme.txt", "text\n");
    assert.equal(stage("readme.txt").code, 2);
    assert.equal(staged(), "");
});

test("malformed and incomplete analysis reports block even if the command exits successfully", (t) => {
    const { dir, env, write, stage, staged } = fixture(t);
    write("file.swift", "let value = 1\n");
    env.PATH = join(dir, "tools") + ":" + env.PATH;
    for (
        const report of [
            "invalid",
            '{"summary":{"parse_error_count":0},"files":[]}',
            '{"summary":{"parse_error_count":1,"parse_error_files":["file.swift"]},"files":[]}',
        ]
    ) {
        const stub = write(join(dir, "tools/cccc"), "#!/bin/sh\necho '" + report + "'\n");
        chmodSync(stub, 0o755);
        const result = stage("file.swift");
        assert.equal(result.code, 2, result.output);
        assert.match(result.output, /cccc/);
        if (report.includes("parse_error_files")) assert.match(result.output, /parse.*file\.swift/i);
        assert.equal(staged(), "");
    }
});

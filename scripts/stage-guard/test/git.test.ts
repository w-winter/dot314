import assert from "node:assert/strict";
import { appendFileSync, copyFileSync, mkdirSync, statSync, symlinkSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { cli, fixture, shim } from "./repo.ts";

test("multiple Stage Guard checkouts find Git without recursing", (t) => {
    const { dir, env, repo, git, write, staged } = fixture(t);
    const copy = join(dir, "another/bin");
    mkdirSync(copy, { recursive: true });
    copyFileSync(shim, join(copy, "git"));
    appendFileSync(join(copy, "git"), "\n# Another checkout\n");
    write(join(dir, "another/scripts/stage-guard/cli.ts"), "");
    const path = [join(shim, ".."), copy, env.PATH].join(":");
    delete env.PI_STAGE_GUARD_GIT;
    env.PATH = path;
    // The broken shims exec each other indefinitely, so this probe must be killable.
    const hangTimeoutMs = 5000;
    const result = spawnSync("git", ["status", "--short"], {
        cwd: repo,
        env,
        timeout: hangTimeoutMs,
        killSignal: "SIGKILL",
    });
    assert.equal(result.status, 0, String(result.error));
    write("note.md", "ok\n");
    git("add", "--", "note.md");
    assert.equal(staged(), "note.md\0");
});

test("global options and the stage synonym use the same policy from a nested directory", (t) => {
    const { repo, run, write, staged } = fixture(t);
    write("sub/bad.py", "value = payload.name or payload.legacy_name\n");
    const alias = run(shim, "stage", "--", "sub/bad.py");
    assert.equal(alias.code, 1, alias.output);
    assert.match(alias.output, /CPL001/);
    const direct = run(shim, "-C", join(repo, "sub"), "--git-dir=../.git", "--work-tree=..", "add", "--", "bad.py");
    assert.equal(direct.code, 1, direct.output);
    assert.match(direct.output, /CPL001/);
    assert.equal(staged(), "");
});

test("symlinked checkout paths identify worktree files, and code-named links stage as links", (t) => {
    const { dir, repo, write, git, run } = fixture(t);
    const alias = join(dir, "alias");
    symlinkSync(repo, alias);
    write("target.ts", "export const number = 42;\n");
    symlinkSync("target.ts", join(repo, "alias.ts"));
    git("add", "--", join(alias, "target.ts"), join(alias, "alias.ts"));
    assert.equal(git("show", ":alias.ts"), "target.ts");
    assert.equal(git("show", ":target.ts"), "export const number = 42;");
    write("build.rs", "fn main() {}\n");
    mkdirSync(join(repo, "crate"));
    symlinkSync("../build.rs", join(repo, "crate/build.rs"));
    const checked = run(process.execPath, cli, "lint", "build.rs", "crate/build.rs");
    assert.equal(checked.code, 0, checked.output);
});

test("an internal symlink cannot redirect a request, even through a checkout alias", (t) => {
    const { dir, repo, write, stage, staged } = fixture(t);
    write("real/info.md", "data\n");
    symlinkSync("real", join(repo, "alias"));
    symlinkSync(repo, join(repo, "back"));
    symlinkSync(repo, join(dir, "checkout"));
    for (const path of ["alias/info.md", join(dir, "checkout/back/real/info.md")]) {
        assert.equal(stage(path).code, 2, path);
        assert.equal(staged(), "");
    }
});

test("copying the index does not make same-timestamp edits look clean to Git", (t) => {
    const { write, git, repo } = fixture(t);
    git("config", "core.trustctime", "false");
    git("config", "core.checkStat", "minimal");
    const file = write("note.txt", "abc\n");
    const date = statSync(file).mtime;
    git("add", "--", "note.txt");
    git("commit", "-qm", "base");
    write("note.txt", "xyz\n");
    utimesSync(file, date, date);
    utimesSync(join(repo, git("rev-parse", "--git-path", "index")), date, date);
    assert.match(git("diff", "--", "note.txt"), /xyz/);
    git("add", "--", "note.txt");
    assert.equal(git("show", ":note.txt"), "xyz");
});

test("unrelated conflicts remain intact while staging and can be resolved explicitly", (t) => {
    const { git, run, write, staged } = fixture(t);
    write("conflict.ts", "export const x = 1;\n");
    git("add", "--", "conflict.ts");
    git("commit", "-qm", "base");
    git("checkout", "-qb", "side");
    write("conflict.ts", "export const x = 2;\n");
    git("add", "--", "conflict.ts");
    git("commit", "-qm", "side");
    git("checkout", "-q", "-");
    write("conflict.ts", "export const x = 3;\n");
    git("add", "--", "conflict.ts");
    git("commit", "-qm", "main");
    assert.equal(run(shim, "merge", "side").code, 1);
    const unresolved = git("ls-files", "--unmerged");
    assert.ok(unresolved.includes("conflict.ts"));
    write("other.ts", "export const y = 1;\n");
    git("add", "--", "other.ts");
    assert.equal(git("ls-files", "--unmerged"), unresolved);
    write("conflict.ts", "export const x = 4;\n");
    git("add", "--", "conflict.ts");
    assert.equal(git("ls-files", "--unmerged"), "");
    assert.equal(staged(), "conflict.ts\0other.ts\0");
});

test("ShellCheck can follow an unchanged source from the staged tree", (t) => {
    const { git, write, stage } = fixture(t);
    write(".shellcheckrc", "external-sources=true\n");
    write("lib.sh", "#!/bin/bash\nexport GREETING=hi\n");
    write("common", "export NAME=reader\n");
    write("lib.inc", "export END='!'\n");
    git("add", "--", ".shellcheckrc", "lib.sh", "common", "lib.inc");
    write("lib.sh", "#!/bin/bash\nexit 1\n");
    write("lib.inc", "if syntax error\n");
    write("run.sh", '#!/bin/bash\nsource ./lib.sh\n. ./common\n. ./lib.inc\necho "$GREETING $NAME$END"\n');
    const checked = stage("run.sh");
    assert.equal(checked.code, 0, checked.output);
});

test("a mixed shell request still checks explicit JS files listed in .eslintignore", (t) => {
    const { write, stage } = fixture(t);
    write(".eslintignore", "code.js\n");
    write("code.js", 'Reflect.get(data, "name");\n');
    write("run.sh", "#!/bin/sh\necho ok\n");
    const result = stage(".eslintignore", "code.js", "run.sh");
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /no-reflect-get/);
});

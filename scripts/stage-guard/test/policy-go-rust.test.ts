import assert from "node:assert/strict";
import { renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { cli, fixture } from "./repo.ts";

test("Go diagnostics still identify the requested file through a symlinked working directory", (t) => {
    const { dir, repo, env, run, write } = fixture(t);
    env.PWD = join(dir, "alias");
    symlinkSync(repo, env.PWD);
    write("go.mod", "module example.com/colours\n\ngo 1.24\n");
    const source = [
        "package colours",
        'import "context"',
        'import "time"',
        "type Colour int",
        "const (",
        "    Red Colour = iota",
        "    Blue",
        ")",
        "func Wait(ctx context.Context) {",
        "    _, _ = context.WithCancel(ctx)",
        "    time.Sleep(1)",
        "}",
        "func Label(c Colour) string {",
        '    switch c { case Red: return "red"; default: return "unknown" }',
        "}",
    ].join("\n");
    const check = () => run(process.execPath, cli, "lint", "colours.go");
    write("colours.go", source);
    const bad = check();
    assert.equal(bad.code, 1, bad.output);
    for (const rule of ["govet", "staticcheck", "exhaustive"]) {
        assert.ok(bad.output.includes("golangci-lint(" + rule + ")"), bad.output);
    }

    write("colours.go", source
        .replace("_, _ =", "_, cancel :=")
        .replace("time.Sleep(1)", "defer cancel()\n    time.Sleep(time.Second)")
        .replace("default:", 'case Blue: return "blue"; default:'));
    const good = check();
    assert.equal(good.code, 0, good.output);
});

test("Go stateless golangci-lint catches errors, supports embed snapshots, notices build-tag files, and fails closed without go.mod", (t) => {
    const { write, stage, staged, git } = fixture(t);
    write("orphan.go", "package orphan\nfunc ok() int { return 1 }\n");
    const noMod = stage("orphan.go");
    assert.equal(noMod.code, 2, noMod.output);
    assert.match(noMod.output, /go\.mod/);

    write("go.mod", "module example.com/demo\n\ngo 1.24\n");
    write("embed.txt", "embedded payload\n");
    write(
        "clean.go",
        [
            "package demo",
            "",
            'import _ "embed"',
            "",
            "//go:embed embed.txt",
            "var payload string",
            "",
            "func Read() string { return payload }",
        ].join("\n"),
    );
    const clean = stage("go.mod", "embed.txt", "clean.go");
    assert.equal(clean.code, 0, clean.output);
    assert.equal(staged(), "clean.go\0embed.txt\0go.mod\0");
    git("commit", "-qm", "clean go module");

    write(
        "defects.go",
        [
            "package demo",
            "",
            'import (',
            '	"context"',
            '	"fmt"',
            '	"net/http"',
            ")",
            "",
            "func fail() error { return fmt.Errorf(\"boom\") }",
            "",
            "func bad(ctx context.Context, url string) error {",
            "	_, _ = context.WithCancel(ctx)",
            "	_ = fail()",
            "	resp, err := http.Get(url)",
            "	if err != nil {",
            "		return nil",
            "	}",
            "	_ = resp.StatusCode",
            '	return fmt.Errorf("wrap: %v", err)',
            "}",
            "",
            "func bareNolint() {",
            "	_ = fail() //nolint",
            "}",
        ].join("\n"),
    );
    const defects = stage("defects.go");
    assert.equal(defects.code, 1, defects.output);
    for (const rule of ["errcheck", "nilerr", "errorlint", "bodyclose", "nolintlint"]) {
        assert.match(defects.output, new RegExp(rule), rule + "\n" + defects.output);
    }

    write(
        "tagged.go",
        [
            "//go:build nonexiststageguardtag",
            "",
            "package demo",
            "",
            "func tagged(x int) int {",
            "	if x > 0 { return 1 }",
            "	return 0",
            "}",
        ].join("\n"),
    );
    const tagged = stage("tagged.go");
    assert.equal(tagged.code, 0, tagged.output);
    assert.match(tagged.output, /build constraint|build tag/i);
    git("reset", "-q", "HEAD", "--", "tagged.go");

    write(
        "tagged.go",
        [
            "//go:build nonexiststageguardtag",
            "",
            "package demo",
            "",
            "func taggedComplex(x int) int {",
            "	if x > 0 { return x }\n".repeat(26),
            "	return 0",
            "}",
        ].join("\n"),
    );
    const taggedComplex = stage("tagged.go");
    assert.equal(taggedComplex.code, 1, taggedComplex.output);
    assert.match(taggedComplex.output, /cccc\(cognitive-complexity\)/);
});

test("Rust checks unwrap when a test helper moves into production", (t) => {
    const { write, stage, git, repo } = fixture(t);
    const helper = "pub fn first(value: Option<i32>) -> i32 { value.unwrap() }\n";
    const source = write("src/tests.rs", helper);
    write("src/test/fixtures.rs", helper);
    const clean = stage("src/tests.rs", "src/test/fixtures.rs");
    assert.equal(clean.code, 0, clean.output);
    git("commit", "-qm", "test helpers");
    renameSync(source, join(repo, "src/lib.rs"));
    const moved = stage("src/tests.rs", "src/lib.rs");
    assert.equal(moved.code, 1, moved.output);
    assert.match(moved.output, /src\/lib\.rs:1.*rust-unwrap-prod/);
});

test("Rust ast-grep catches production unwrap, discarded ok, debug macros, empty Err arms, unsafe, and unexplained attributes", (t) => {
    const { write, stage, staged } = fixture(t);
    write(
        "src/clean.rs",
        [
            "#[allow(dead_code, reason = \"retained for public crate API stability across callers\")]",
            "pub fn safe_fn(x: Option<i32>, r: Result<i32, &str>, p: *const i32) -> Result<i32, String> {",
            "    let _maybe = r.ok();",
            "    let value = x.expect(\"caller guarantees non-empty option\");",
            "    match r {",
            "        Ok(v) => println!(\"{}\", v),",
            "        Err(err) => return Err(err.to_string()),",
            "    }",
            "    // SAFETY: pointer is non-null and points to initialized i32 for this call",
            "    let deref = unsafe { *p };",
            "    let _ = value + deref;",
            "    Ok(value)",
            "}",
            "",
            "#[cfg(test)]",
            "mod tests {",
            "    mod nested {",
            "        fn helper() -> i32 { Some(1).unwrap() }",
            "    }",
            "    #[test]",
            "    fn unit_case() { let _ = Some(2).unwrap(); }",
            "}",
            "",
            "#[tokio::test]",
            "async fn async_case() { let _ = Some(3).unwrap(); }",
        ].join("\n"),
    );
    write("tests/integration.rs", "fn integration_case() { let _ = Some(1).unwrap(); }\n");
    const clean = stage("src/clean.rs", "tests/integration.rs");
    assert.equal(clean.code, 0, clean.output);
    assert.equal(staged(), "src/clean.rs\0tests/integration.rs\0");

    write(
        "src/bad.rs",
        [
            "#[cfg(test)]",
            "mod tests { fn ok() { let _ = Some(1).unwrap(); } }",
            "",
            "pub fn prod(x: Option<i32>, r: Result<i32, &str>, p: *const i32) {",
            "    let _a = x.unwrap();",
            "    r.ok();",
            "    todo!();",
            "    unimplemented!();",
            "    dbg!(x);",
            "    match r { Ok(_) => {}, Err(_) => {} }",
            "    match r { Ok(_) => {}, Err(_e) => { /* ignore */ } }",
            "    match r { Ok(_) => {}, Err(_) => () }",
            "    let _u = unsafe { *p };",
            "}",
            "",
            "#[allow(dead_code)]",
            "fn no_reason() {}",
            "",
            '#[expect(dead_code, reason = "")]',
            "fn empty_reason() {}",
        ].join("\n"),
    );
    const bad = stage("src/bad.rs");
    assert.equal(bad.code, 1, bad.output);
    for (
        const pattern of [
            /src\/bad\.rs:5\t.*rust-unwrap-prod/,
            /src\/bad\.rs:6\t.*rust-discarded-ok/,
            /src\/bad\.rs:7\t.*rust-unfinished-or-debug-macro/,
            /src\/bad\.rs:8\t.*rust-unfinished-or-debug-macro/,
            /src\/bad\.rs:9\t.*rust-unfinished-or-debug-macro/,
            /src\/bad\.rs:10\t.*rust-empty-err-arm/,
            /src\/bad\.rs:11\t.*rust-empty-err-arm/,
            /src\/bad\.rs:12\t.*rust-empty-err-arm/,
            /src\/bad\.rs:13\t.*rust-undocumented-unsafe/,
            /src\/bad\.rs:16\t.*rust-unexplained-attribute/,
            /src\/bad\.rs:19\t.*rust-unexplained-attribute/,
        ]
    ) assert.match(bad.output, pattern, bad.output);
});

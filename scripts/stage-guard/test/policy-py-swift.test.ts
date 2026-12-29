import assert from "node:assert/strict";
import test from "node:test";
import { cli, fixture } from "./repo.ts";

test("Python Ruff checks catch swallowed exceptions, missing causes, blanket ignores, and duplicate arms", (t) => {
    const { write, stage, staged } = fixture(t);
    write(
        "bad.py",
        [
            "def f(items=[]):",
            "    try:",
            "        work()",
            "    except:",
            "        return 1",
            "    try:",
            "        work()",
            "    except Exception:",
            "        return 2",
            "    try:",
            "        work()",
            "    except KeyError:",
            "        pass",
            "    for item in items:",
            "        try:",
            "            work(item)",
            "        except ValueError:",
            "            continue",
            "    try:",
            "        work()",
            "    except ValueError:",
            '        raise RuntimeError("wrap failed")',
            "    if items:",
            "        return 3",
            "    elif items:",
            "        return 3",
            "    x = 1  # noqa",
            "    y = 2  # type: ignore",
            "    return x + y",
        ].join("\n"),
    );
    const bad = stage("bad.py");
    assert.equal(bad.code, 1, bad.output);
    for (const code of ["B006", "E722", "BLE001", "S110", "S112", "B904", "SIM114", "PGH004", "PGH003"]) {
        assert.match(bad.output, new RegExp("\\t" + code + "\\t"), code + "\n" + bad.output);
    }
    assert.equal(staged(), "");

    write(
        "good.py",
        [
            "def f(items: list[str] | None = None) -> int:",
            "    values = items if items is not None else []",
            "    try:",
            "        return len(values)",
            "    except ValueError as err:",
            '        raise RuntimeError("count failed") from err',
        ].join("\n"),
    );
    const good = stage("good.py");
    assert.equal(good.code, 0, good.output);
});

test("Python canonical-path detection handles old/new remaps and multiline branch edits", (t) => {
    const { write, git, run, stage } = fixture(t);
    write(
        "remap.py",
        [
            "def read(data):",
            "    name = data.new_name or data.old_name",
            "    if data.new_id is None:",
            '        return data.old_id or ""',
            "    return name",
        ].join("\n"),
    );
    const whole = run(process.execPath, cli, "canonical", "remap.py");
    assert.equal(whole.code, 1, whole.output);
    assert.match(whole.output, /CPL001 remap\.py:2:/);
    assert.match(whole.output, /CPL002 remap\.py:3:/);

    write(
        "branch.py",
        [
            "def resolve(row):",
            "    if not row.name:",
            "        return row.display_name",
            "    return row.name",
        ].join("\n"),
    );
    git("add", "--", "branch.py");
    git("commit", "-qm", "base");
    write(
        "branch.py",
        [
            "def resolve(row):",
            "    if not row.name:",
            "        return row.legacy_name",
            "    return row.name",
        ].join("\n"),
    );
    const changed = stage("branch.py");
    assert.equal(changed.code, 1, changed.output);
    assert.match(changed.output, /CPL002 branch\.py:2:/);

    write(
        "branch.py",
        [
            "def resolve(row):",
            "    if not row.name:",
            "        # compat-ok: persisted pre-rename jobs still populate legacy_name",
            "        return row.legacy_name",
            "    return row.name",
        ].join("\n"),
    );
    const explained = stage("branch.py");
    assert.equal(explained.code, 0, explained.output);
});

test("Swift curated SwiftLint blocks force operations with silent-default guidance and skips formatting noise", (t) => {
    const { write, stage, staged } = fixture(t);
    write(
        "clean.swift",
        [
            "struct Loader {   ",
            "    init() {}",
            "    func load(_ read: () throws -> Int?) throws -> Int {",
            "        do {",
            "            guard let value = try read() else { return 0 }",
            "            return value",
            "        } catch {",
            "            throw error",
            "        }",
            "    }",
            "}",
        ].join("\n"),
    );
    const clean = stage("clean.swift");
    assert.equal(clean.code, 0, clean.output);
    assert.equal(staged(), "clean.swift\0");

    write(
        "unsafe.swift",
        [
            "func bad(_ opt: Int?, _ anyVal: Any, _ run: () throws -> Int) -> Int {",
            "    let a = opt!",
            "    let b = anyVal as! Int",
            "    let c = try! run()",
            "    return a + b + c",
            "}",
        ].join("\n"),
    );
    const bad = stage("unsafe.swift");
    assert.equal(bad.code, 1, bad.output);
    assert.match(bad.output, /unsafe\.swift:2\t.*force_unwrapping.*silent default/i);
    assert.match(bad.output, /unsafe\.swift:3\t.*force_cast/);
    assert.match(bad.output, /unsafe\.swift:4\t.*force_try.*silent default/i);
});

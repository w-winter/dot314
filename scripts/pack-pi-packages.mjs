import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { globSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";

const root = resolve(import.meta.dirname, "..");

function expectedFiles(packageDir, copies) {
    const expected = new Map();
    for (const { from, to } of copies) {
        const source = resolve(packageDir, from);
        if (!statSync(source).isDirectory()) {
            expected.set(to, source);
            continue;
        }
        for (const file of readdirSync(source, { recursive: true })) {
            const path = join(source, file);
            if (statSync(path).isFile()) expected.set(join(to, file), path);
        }
    }
    return expected;
}

function packAndCheck(packageDir) {
    const manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
    const expected = expectedFiles(packageDir, manifest.dot314Prepack.copy);
    const [packed] = JSON.parse(execFileSync("npm", ["pack", "--json", "--pack-destination", root], {
        cwd: packageDir,
        encoding: "utf8",
    }));
    const archive = join(root, packed.filename);
    const files = new Set(packed.files.map(file => file.path));

    for (const entry of manifest.pi.extensions) {
        assert.ok(files.has(entry), `Missing extension: ${entry}`);
    }
    for (const [file, source] of expected) {
        assert.ok(files.has(file), `Missing from tarball: ${file}`);
        const contents = execFileSync("tar", ["-xOf", archive, `package/${file}`]);
        assert.ok(contents.equals(readFileSync(source)), `Stale copy in tarball: ${file}`);
    }
    for (const file of files) {
        if (file.startsWith("extensions/")) {
            assert.ok(expected.has(file), `Undeclared file in tarball: ${file}`);
        }
    }
}

const manifests = globSync("packages/*/package.json", { cwd: root });
assert.ok(manifests.length, "No standalone packages found");
for (const manifest of manifests.sort()) {
    test(dirname(manifest), () => packAndCheck(resolve(root, dirname(manifest))));
}

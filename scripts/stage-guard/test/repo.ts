import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { TestContext } from "node:test";

const root = resolve(import.meta.dirname, "../../..");
export const shim = join(root, "bin/git");
export const scan = join(root, "bin/slop-in-diff");
export const cli = join(root, "scripts/stage-guard/cli.ts");

export function fixture(t: TestContext) {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "stage-guard-")));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const repo = join(dir, "repo");
    mkdirSync(repo);
    const env: NodeJS.ProcessEnv = {
        ...process.env,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.invalid",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.invalid",
        PI_STAGE_GUARD_SCOPE: "changed-lines",
    };
    delete env.GIT_INDEX_FILE;
    delete env.PI_STAGE_GUARD_WARNING_PATHS;
    delete env.SLOP_COMPLEXITY_CONFIG;

    function write(path: string, contents: string) {
        const name = resolve(repo, path);
        mkdirSync(dirname(name), { recursive: true });
        writeFileSync(name, contents);
        return name;
    }

    function run(command: string, ...args: string[]) {
        const result = spawnSync(command, args, { cwd: repo, env, encoding: "utf8" });
        if (result.error) throw result.error;
        return { code: result.status, output: result.stdout + result.stderr };
    }

    function git(...args: string[]) {
        const { code, output } = run(shim, ...args);
        if (code !== 0) throw new Error(output);
        return output.trimEnd();
    }

    const stage = (...paths: string[]) => run(shim, "add", "--", ...paths);
    const staged = () => git("diff", "--cached", "--name-only", "-z");
    git("init", "--quiet");
    return { dir, repo, env, git, run, stage, staged, write };
}

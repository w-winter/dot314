import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { readConfig } from "./analyzer.ts";
import { canonicalPath, records, type Repository } from "./git.ts";
import { lint } from "./lint.ts";

const absolute = z.string().refine(
    (value) => isAbsolute(value) || value.startsWith("~/"),
    "Expected an absolute or ~/ path",
)
    .transform((path) => canonicalPath(path.startsWith("~/") ? join(homedir(), path.slice(2)) : path));
const warnings = z.strictObject({ files: z.array(absolute), roots: z.array(absolute) });

export function warningPaths() {
    const file = process.env.PI_STAGE_GUARD_WARNING_PATHS ?? join(import.meta.dirname, "warning_paths.json");
    if (!existsSync(file)) throw new Error("Missing " + file + ". Copy warning_paths.example.json to this location.");
    return readConfig(file, warnings);
}

export async function checkCandidate(repo: Repository, paths: string[]) {
    const scope = process.env.PI_STAGE_GUARD_SCOPE ?? "changed-lines";
    if (scope !== "changed-lines" && scope !== "whole-file") throw new Error("Invalid PI_STAGE_GUARD_SCOPE: " + scope);
    const policy = warningPaths();
    const [main] = records(repo.git(["worktree", "list", "--porcelain", "-z"]));
    const primary = main.slice("worktree ".length);
    const listed = (path: string) =>
        [repo.root, primary].some((dir) => {
            const file = canonicalPath(join(dir, path));
            return policy.files.includes(file) ||
                policy.roots.some((root) => file === root || file.startsWith(join(root, "/")));
        });
    const whole = scope === "whole-file";
    return lint(
        repo,
        {
            source: { kind: "staged" },
            diff: ["--cached"],
            paths,
            whole,
            include: whole ? "files" : "diff",
        },
        "lint",
        undefined,
        listed,
    );
}

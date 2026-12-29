# Stage Guard

Stage Guard checks a coding agent's changes when the agent runs `git add` or `git stage`. A blocking finding leaves the entire request unstaged, so the agent can correct the code before the operator reviews the staged diff. The [Pi extension](../../extensions/git-add-guard/) routes staging commands through the guard. The same [Git wrapper](../../bin/git) works in a shell.

An agent fixing a missing field might try an older field name, turn a read error into an empty result, or add a type assertion. Each choice can make it harder to tell which inputs a function accepts and how it fails. Stage Guard checks for these patterns deterministically, without spending model tokens on another review pass or repeating the rules in every prompt.

## Example

In `src/job.ts`, an agent adds a second field name to handle missing data:

```ts
const name = payload.name ?? payload.legacyName;
```

```console
$ git add -- src/job.ts
CPL001 src/job.ts:1:14 Speculative compatibility default. Use one code path or explain why both are needed with // compat-ok: <reason>.
```

The diagnostic calls for a decision about the data. If every job uses `name`, the extra path can go. If queued jobs still need the old field, the reason belongs next to the code:

```ts
// compat-ok: Jobs queued before the field rename still have legacyName.
const name = payload.name ?? payload.legacyName;
```

## Installation

Requires Node.js 24, npm, Git 2.40 or later, and Bash. These commands run from the root of a dot314 checkout. The gitignored `warning_paths.json` file is required even when its [warning-only path lists](#exceptions) are empty.

```bash
guard=$PWD
npm ci --ignore-scripts --prefix scripts/stage-guard
cp -n scripts/stage-guard/warning_paths.example.json scripts/stage-guard/warning_paths.json
node scripts/stage-guard/cli.ts --doctor
```

`--doctor` checks the local configuration and core tools and lists missing executables by language. Staging runs only the tools for the files in the request. `--doctor --all` requires the full toolchain.

| Language | Additional requirements |
| --- | --- |
| JavaScript and TypeScript | The Node dependencies above, plus the target project's dependencies and generated types for TypeScript |
| Python | `uv` with Python available offline, `ruff`, `cccc` |
| Shell | `shellcheck`, `ast-grep` |
| Swift | `swiftlint`, `ast-grep`, `cccc` |
| Go | `go`, `golangci-lint`, `ast-grep`, `cccc`, and locally available modules |
| Rust | `ast-grep`, `cccc` |

On macOS, Homebrew provides `uv`, `ruff`, `shellcheck`, `swiftlint`, `ast-grep`, `go`, and `golangci-lint`. `uv python install 3.14` makes Python available offline. The [CI workflow](../../.github/workflows/stage-guard.yml) uses [cccc 1.7.0](https://github.com/moznion/cccc/releases/tag/v1.7.0) on `PATH` and pairs Go 1.27.5 with [golangci-lint 2.16.0](https://github.com/golangci/golangci-lint/releases/tag/v2.16.0).

## Staging

From the target worktree, `"$guard/bin/git" add -- src/job.ts` checks a single staging request. `export PATH="$guard/bin:$PATH"` routes subsequent Git commands in that shell through the wrapper. Other Git commands pass through to the first Git executable outside a Stage Guard checkout. `PI_STAGE_GUARD_GIT` selects a specific Git executable by absolute path.

The wrapper accepts explicit files and subdirectories and rejects broad requests such as `git add .` and `git add -A`, as well as partial hunk staging such as `git add -p`. If a requested path already has staged changes, the wrapper stops so the operator can inspect `git diff --cached` before replacing anything.

Git prepares the requested changes in a private index. Stage Guard reads the file contents from that index and publishes the exact Git objects that passed, together in one operation. Later edits stay in the working tree. If another process stages unrelated changes during analysis, the guard keeps them and rechecks the combined result. A conflicting change or a new `HEAD` stops the request.

By default, findings on added or modified lines count. When a rename makes a rule applicable for the first time, that rule checks the whole file. `PI_STAGE_GUARD_SCOPE=whole-file` applies all relevant checks to whole files.

## What runs

| Files | Checks |
| --- | --- |
| `.js`, `.jsx`, `.mjs`, `.cjs`, `.ts`, `.tsx` | [slop-scan](https://github.com/benvinegar/slop-scan) compares helpers across files and flags catches that hide errors. [Oxlint](oxlint.json) and the vendored [anti-slop rules](vendor/anti-slop/src/) check for unreachable or duplicate branches, empty blocks, lost error causes, focused tests, module mocks, and attempts to bypass type checks. |
| `.ts`, `.tsx` | [Typed ESLint](conditions.ts) also checks redundant conditions and assertions, unhandled or misused promises, incomplete switches, and `typeof` on unparsed inputs. `node:test` registrations are allowed, but a subtest's promise needs handling. |
| `.py` | [Ruff](ruff.toml) checks swallowed exceptions, lost exception causes, unused or undefined names, mutable defaults, redundant conditions, and blanket or unused suppressions. |
| `.sh`, `.bash`, `.ksh` | ShellCheck checks shell syntax, quoting, variable expansion, and sourced files when `external-sources=true` is set in `.shellcheckrc`. |
| `.swift` | [SwiftLint](swiftlint.yml) checks forced casts, forced tries, forced unwraps, and overly broad or unnecessary rule disables. |
| `.go` | [golangci-lint](golangci.yml) checks affected packages for discarded errors, lost error chains, missing cancellation or response cleanup, incomplete switches, and other `govet` and `staticcheck` findings. |
| `.rs` | [ast-grep](rust-rules.yml) checks production `.unwrap()` calls, discarded `.ok()` results, empty `Err` arms, `todo!`, `unimplemented!`, `dbg!`, undocumented `unsafe` blocks, and unexplained lint exceptions. |

Every finding from these analyzers blocks staging, even when the underlying tool labels it as a warning. Only cccc uses a separate warning tier.

### Compatibility and type boundaries

`CPL001` flags defaults and `CPL002` flags branches that look like transitions between old and new representations in TypeScript or Python. These are heuristics based on syntax, names, and string literals. A `canonical-path-lint.json` file in the worktree root can set `include`, `exclude`, `compat_keywords`, `suppression_prefix`, and `min_reason_length`. The [default policy](canonical.ts) excludes paths such as `vendor/`, `tests/`, and `migrations/`.

The guard permits `typeof` in TypeScript when narrowing a declared union, in explicit type guards, and in boundary parsers with a concrete return type. Parser names start with `parse`, `decode`, `deserialize`, or `validate` as a separate word. JavaScript uses a syntax-only `typeof` check with the same parser naming convention.

Typed analysis follows project references and prefers `tsconfig.eslint.json` over `tsconfig.json` in the same directory. Files outside a build use the nearest applicable compiler options. When a solution `tsconfig.json` lists only project references, Stage Guard uses a referenced project if exactly one resolves the file's imports; otherwise it uses that config's own compiler options or standalone strict NodeNext settings. Missing imports and invalid compiler settings block analysis, so new files that depend on each other belong in the same staging request.

### Complexity

A body edit can add branches even when a function's declaration line does not change. In changed-line mode, Stage Guard compares any function above a complexity limit against its score before the edit using Git's diff and the analyzer's function metadata. Only new functions above the limit, functions crossing the limit, and over-limit functions whose score increases block staging. Any function without a matching earlier declaration counts as new.

Cyclomatic complexity counts paths through a function, while cognitive complexity also weights nesting:

| Languages | Cyclomatic limit | Cognitive limit |
| --- | --- | --- |
| JavaScript, TypeScript | Blocks above 20 (Oxlint) | Blocks above 15 (SonarJS) |
| Python | Blocks above 10 (Ruff) | Warns 16 through 25, blocks above 25 ([cccc](complexity_rules.json)) |
| Swift | Blocks above 10 (SwiftLint) | Warns 16 through 25, blocks above 25 ([cccc](complexity_rules.json)) |
| Go, Rust | Blocks above 20 ([cccc](complexity_rules.json)) | Warns 16 through 25, blocks above 25 ([cccc](complexity_rules.json)) |

`SLOP_COMPLEXITY_CONFIG` selects an alternate threshold file for cccc.

### Exceptions

Suppression directives require specific rule names and an explanation of at least 12 characters. The syntax depends on the tool:

```text
// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Older clients still send null.
// oxlint-disable-next-line typescript/no-non-null-assertion -- The guard above checked this key.
# noqa: F821  # The host injects this name at startup.
# type: ignore[attr-defined]  # The plugin adds this attribute at runtime.
# shellcheck disable=SC2086  # These flags require word splitting.
// swiftlint:disable:next force_unwrapping - The set contains at least one entry.
//nolint:errcheck // The connection is already closing.
#[allow(dead_code, reason = "The C library calls this function.")]
```

TypeScript assertions other than `as const` and Rust `unsafe` blocks require a `SAFETY:` comment explaining the invariant. `@ts-expect-error` requires an explanation, and `@ts-ignore` and `@ts-nocheck` block staging. Rust `expect` attributes follow the same convention as `allow`. For `// ast-grep-ignore: rule-id`, the explanation goes in the preceding comment.

The operator can list individual files or directory roots in `scripts/stage-guard/warning_paths.json` using absolute or `~/` paths, following the schema in [warning_paths.example.json](warning_paths.example.json). `PI_STAGE_GUARD_WARNING_PATHS` selects a different policy file. Findings and checker failures for listed paths print as warnings, while unlisted paths in the same request still block. Entries under the main worktree also apply to the corresponding paths in linked worktrees.

## Checks without staging

These examples run in the target worktree with `guard` set to the absolute path of the dot314 checkout. Standalone checks ignore the local warning policy.

```bash
node "$guard/scripts/stage-guard/cli.ts" lint --staged
node "$guard/scripts/stage-guard/cli.ts" lint --base main --changed-lines
node "$guard/scripts/stage-guard/cli.ts" canonical src/job.py
node "$guard/scripts/stage-guard/cli.ts" conditions --staged --changed-lines
"$guard/bin/slop-in-diff" HEAD^ HEAD
```

`lint` runs all applicable checks. `canonical` and `conditions` select the compatibility and typed condition policies respectively, default to whole files, and accept `--config <file>`. `--all` checks every supported file in the repository. `slop-in-diff` runs the external analyzers, suppression checks, and the TypeScript `typeof` rule on a Git diff, and accepts pathspecs after `--`.

Exit status `0` means no blocking findings, `1` means blocking findings, and `2` means a usage, configuration, or analysis failure. From dot314, `npm run check --prefix scripts/stage-guard` runs the type checker and behavioral tests with the full toolchain.

## Limits

- Stage Guard is for trusted repositories. Analyzers can load project configuration and plugins, including those from an earlier revision during a rename or complexity-growth check. Direct writes to the index and other Git clients can bypass the wrapper, and commands with a separate `GIT_INDEX_FILE` go straight to Git.
- Go and shell checks can require temporary disk space for every tracked regular file. Go runs offline and needs `go.mod` in the snapshot. Files excluded by the current build constraints get a notice and still undergo complexity checks.
- Rust checks use syntax. The unwrap rule exempts test attributes, `cfg(test)`, `test/`, `tests/`, `test.rs`, `tests.rs`, `*_test.rs`, `benches/`, and `examples/`. Project builds and Clippy handle type-dependent cases such as discarded `#[must_use]` values.
- A parser failure, including Swift syntax that the installed cccc version cannot parse, stops analysis. For TypeScript projects with `strictNullChecks` disabled, changed-line mode prints a warning and whole-file mode blocks on the compiler limitation.

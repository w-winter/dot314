# Scripts

| Symbol | Meaning |
|--------|-------------------------|
| ● | original |
| ◐ | forked & modified |
| ○ | republished unmodified |

- ● [`agy-grounded-compaction/`](agy-grounded-compaction/) ([README](./agy-grounded-compaction/README.md))
  - Antigravity CLI (`agy`) `PreInvocation` hook that detects each new native `CHECKPOINT` in `transcript.jsonl`, runs [`grounded-compaction`](../extensions/grounded-compaction/README.md) through `pi -p`, and injects the summary plus deduplicated verbatim pre-compaction user messages into the next model call without spending Antigravity quota
  - Reads `extensions/grounded-compaction/config.json` and `compaction-prompt.md` on each compaction, routes large spans to `largeContextPreset`, reconstructs the active branch across `/rewind`, resolves fork parent lineage via `# User Requests` (failing closed when ambiguous), and splits output into `<= 38,000`-byte `systemMessage` steps under Antigravity's 48 KiB cap
  - Stores per-session state and JSONL logs under `<appDataDir>/brain/<conversationId>/.system_generated/grounded-compaction/` (where `<appDataDir>` is `~/.gemini/antigravity-cli` for the CLI)
  - Requires Node 24+ and the `pi` CLI

- ● [`agy-session-ask/`](agy-session-ask/) ([README](./agy-session-ask/README.md))
  - Command-line companion to [`session-ask`](../extensions/session-ask/README.md) for Antigravity CLI transcripts, providing `lineage` (stitched parent-fork chains) and `ask` (focused answers with `[step N]` citations)
  - Reuses `agy-grounded-compaction`'s rewind pruning and lineage resolver. See [configuration](agy-session-ask/README.md#configuration-and-behavior) to use the [example analyst prompt](../examples/agents/session-ask-analyst.md) or override the model and thinking level.
  - Sends rendered transcripts up to 32,000 characters inline to `pi -p --no-tools`, and queries larger transcripts read-only through `pi -p --tools read,grep` in a temporary directory

- ● [`pi-package-prepack.mjs`](pi-package-prepack.mjs)
  - Build-time `prepack` helper invoked by standalone npm packages under [`packages/`](../packages/) according to each package's `dot314Prepack` field in `package.json`
  - Cleans declared output paths inside the package directory, copies the source files listed in `dot314Prepack.copy`, and aborts publishing if any non-example `.json` file appears under `extensions/` unless explicitly listed in `dot314Prepack.allowJson`

- ● [`pack-pi-packages.mjs`](pack-pi-packages.mjs)
  - Runs `npm pack` in each standalone package directory, checks that the tarball contains every declared Pi entrypoint, and compares each file listed in `dot314Prepack.copy` with its source. It also rejects undeclared files under `extensions/`.
  - Each package has a local `.npmrc` that enables lifecycle scripts in that directory. This lets `prepack` refresh the source files even when your user configuration sets `ignore-scripts=true`.

  To prepare a release, commit the source and version changes, then run these commands from the repository root with Node.js 24, npm, Git and tar. Build from a fresh export so local Pi settings and generated files from previous releases stay out of the tarballs.

  ```bash
  build=$(mktemp -d)
  git archive HEAD | tar -xf - -C "$build"
  node --test "$build/scripts/pack-pi-packages.mjs"
  ```

  If the test runner reports zero failures, choose the package and version to release from `ls "$build"/*.tgz`. Run `npm publish "$build/<name>-<version>.tgz"` with that filename. Publishing from a directory would repack the files after verification.

- ● [`session-index/`](session-index/)
  - Incremental SQLite WAL + FTS5 indexer and BM25 search CLI (`session-index`) covering Pi, Claude Code, Codex, and Antigravity (`agy`) sessions in `~/.cache/session-index/sessions.sqlite`
  - Indexes user and assistant prose, branch summaries, compaction summaries, compressed `parent_id` tree pointers, and bounded tool-call metadata (tool name, target, error status, result byte size, error excerpt, and source JSONL line number)
  - Supports identifier-safe phrase search, parenthesized `OR` groups, role/agent/project/model/date/tool filters, branch-aware `context --branch` lookup, and concurrent read-only DuckDB `ATTACH (TYPE sqlite, READ_ONLY)` analytics

- ● [`session-view/`](session-view/)
  - Multi-format session log viewer (`session-view`) dispatching to dedicated extractors for Pi, Claude Code, Codex, Antigravity (`agy`), and RepoPrompt `AgentSession-*.json` files
  - To investigate Codex transcripts with [Pi Interactive Subagents](https://github.com/w-winter/pi-interactive-subagents), copy [codex-session-investigator.md](../examples/agents/codex-session-investigator.md) into `~/.pi/agent/agents/`. Adjust the model and the path to `session-view` in your copy to match your setup.
  - Renders prose-only by default and supports `--include-tool-calls`, `--include-tool-results`, `--latest`, `--path`, and UUID prefix resolution

- ● [`stage-guard/`](stage-guard/)
  - Deterministic staging gate covering JavaScript, TypeScript, Python, shell, Swift, Go, and Rust before changes enter the Git index. Integrates with Pi through [git-add-guard](../extensions/git-add-guard/) or runs standalone on a worktree, the index, or a commit range.

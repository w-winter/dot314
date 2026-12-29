# Changelog

## [0.4.2] - 2026-12-29

### Changed
- The built-in `session_ask` prompt asks the analyst to use recorded model IDs to attribute recommendations in multi-model sessions, check summaries against original entries, and trace decisions through later corrections
- Even with a custom prompt, `session_ask` asks the analyst to distinguish the person who pasted a conversation from the speakers named in it
- `session_ask` tells the analyst how many turns it has and when to submit a partial answer with supporting evidence. It skips searches on the last turn and reports citation errors together so the analyst can correct them in one reply
- If `session_ask` runs out of turns, the error distinguishes a missing submission from a rejected one and gives the last rejection reason. Failure details include turn and submission counts, plus the model and thinking level when available

## [0.4.1] - 2026-12-27

### Added
- `session_entries` includes the recorded `model` ID (without provider) on assistant entries in both structured pages and readable headers
- `session_ask` includes the verified `model` ID on assistant citations in both formatted answers and `details.evidence`

### Fixed
- When `session_entries` cannot read requested entry IDs, the error lists every missing ID grouped by cause: on another branch (with that branch's last entry), outside the selected scope, or absent from the session

## [0.4.0] - 2026-12-26

### Added
- `session_entries` supports relevance-ranked `keywords` search (using Node.js 22.19 or later with SQLite FTS5), literal `query` search, scans from `fromEntryId`, and batch reads by `entryIds` with optional `around` neighbors
- `compactTools: true` on `session_entries` shows tool status, result IDs, and nested activity on assistant entries
- `maxSearchResults` and `maxReadEntries` config options cap result pages for both the main agent and the analyst
- Each user message in `session_intent` includes `precedingAssistantEntryId` so callers can inspect the nearest earlier assistant message behind a short reply

### Changed
- **Breaking:** `session_entries` replaces `session_read`. Use `session_entries({ entryId })` for a single message. Scripts now receive a page object instead of a string (read `page.entries[0].text` and pass `nextOffset` as `offset` for more). The default page budget is 12,000 characters including metadata (previously 4,000 characters of text)
- **Breaking (analyst prompts):** `codemode` (exposing `tools.session_entries`) replaces the analyst's `session_read`, `session_search`, `session_window`, `session_code`, `session_meta`, and `session_lineage` tools. Update custom `session-ask-analyst` prompt files to use `codemode` with `await tools.session_entries({})` and `session_answer`
- Direct calls to `session_intent` and `session_entries` label their output as quoted history. Post-compaction `scope: "compacted"` hints appear only when the agent can call `session_entries`, and fork hints appear only when it can call both `session_lineage` and `session_intent`
- Declared `engines.node >=22.19.0`

## [0.3.5] - 2026-12-25

### Added
- `session_intent` tool to recover user messages and compaction summaries from the current session, a parent session, or any `.jsonl` file
- `atEntryId` cutoff parameter on `session_intent`, `session_read`, and `session_ask` to read history through a specific entry

### Removed
- Removed the optional `pi-codex-conversion` Code Mode bridge

## [0.3.0] - 2026-12-24

### Added
- `session_read` tool to read individual Pi session entries by ID on the active branch, a selected branch (`leafId`), or across scopes (`branch`, `compacted`, `all`)
- Verified analyst citations (through `session_answer`) and inference token and cost reporting in `session_ask` results
- Match-centered, paginated, role- and tool-filtered analyst search covering full tool arguments and recorded tool results

### Changed
- Scoped `session_ask` to the active branch (`scope: "branch"`) by default instead of reading the whole session file, with `scope` and `leafId` selection
- Replaced the analyst's `session_shell` (`just-bash`) tool with `session_code` running inside Pi's native `@earendil-works/pi-codemode` sandbox, and routed analyst requests through Pi's model registry
- Retained Pi entry IDs and full tool results in rendered transcripts
- Raised Pi peer dependencies to `@earendil-works/pi-ai` and `@earendil-works/pi-coding-agent` `>=1.0.0`

### Fixed
- Resolved parent session paths directly from the live session header

## [0.2.6] - 2026-12-14

### Fixed
- The npm package now includes the `pi-codex-conversion` Code Mode bridge and Pi 0.84 header support from 0.2.4, and the fork-hint system-prompt section fix from 0.2.5

## [0.2.5] - 2026-11-02

### Fixed
- Added the fork-lineage prompt hint as a `fork_lineage` system prompt section instead of replacing the entire system prompt (available on npm starting in 0.2.6)

## [0.2.4] - 2026-09-03

### Added
- Optional bridge exposing `session_ask` and `session_lineage` inside `pi-codex-conversion` Code and Notebook Mode (available on npm starting in 0.2.6)

### Changed
- Updated `@earendil-works/pi-ai` and `@earendil-works/pi-coding-agent` peer dependencies to `>=0.84.0`

### Fixed
- Supported nullable provider headers in Pi 0.84 (available on npm starting in 0.2.6)

## [0.2.3] - 2026-05-07

### Changed
- Migrated Pi runtime dependencies to `@earendil-works/pi-coding-agent` (`>=0.74.0`) and `@earendil-works/pi-tui`

## [0.2.2] - 2026-04-24

### Changed
- Migrated to Pi 0.69 session APIs and `typebox`, raising `@earendil-works/pi-coding-agent` (then `@mariozechner/pi-coding-agent`) peer dependency to `>=0.69.0`

## [0.2.1] - 2026-04-15

### Changed
- Updated rendered transcript speaker prefixes from `A:` to `ASSISTANT:`
- Updated Pi peer dependency to `>=0.63.1` for Pi 0.63.1 compatibility

## [0.2.0] - 2026-02-15

### Added
- Sandboxed `just-bash` v2 execution (`^2.10.0`) for exploring transcripts in the analyst

## [0.1.1] - 2026-02-04

### Changed
- Parsed analyst agent frontmatter using `pi-coding-agent`'s YAML parser and preferred `modelRegistry.find` when resolving the analyst model

## [0.1.0] - 2026-02-04

### Added
- Initial release: `session_ask`, `/session-ask`, and `session_lineage` tools for querying pre-compaction, parent-fork, and external Pi session histories via an isolated analyst subagent

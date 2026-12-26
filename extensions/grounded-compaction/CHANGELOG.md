# Changelog

## [0.4.2] - 2026-12-26

### Changed
- Updated example retrieval cues in `compaction-prompt.md.example` and documentation to reference `pi-session-ask` 0.4.0's `session_entries` parameters (`entryId`, `keywords`, `query`, and `entryIds` with `around`)

## [0.4.1] - 2026-12-25

### Fixed
- Sized summarization prompts per model (1 token per 3 UTF-8 bytes for `gpt-` models, 1 per 2 bytes for others), shortened oversized tool results after trying `largeContextPreset`, and retried once with a smaller prompt when a provider rejects a request as too long
- Shared grounded compaction handlers with `codex-compaction-coordinator` when both extensions run together

## [0.4.0] - 2026-12-24

### Added
- `summarizerPriorUserMessageTokens` config option (default `24000`, set to `null` to disable) giving the summarizer a separate token budget to inspect earlier user messages starting with the second compaction
- User entry IDs included in retrieval cues so follow-up turns can fetch exact historical messages by ID

### Fixed
- Declared `@earendil-works/pi-agent-core` in `peerDependencies`

## [0.3.11] - 2026-12-18

### Fixed
- Updated the shared `files-touched` collector to track file tools invoked inside notebook code cells

## [0.3.10] - 2026-12-14

### Fixed
- The npm package now includes the extension updates from 0.3.5 through 0.3.9, including the inlined token estimator from 0.3.5, retention-prompt scoping from 0.3.6, template deduplication from 0.3.7, hidden-reader shell reads from 0.3.8, and continuation-capacity checks from 0.3.9

## [0.3.9] - 2026-12-10

### Fixed
- Checked continuation capacity against the model active when the summary finishes rather than the model active when compaction started (available on npm starting in 0.3.10)

## [0.3.8] - 2026-11-27

### Fixed
- Allowed shell reading tools (`exec`, `exec_command`) during required-reading enforcement when the model cannot call Pi's native `read` tool directly (available on npm starting in 0.3.10)

## [0.3.7] - 2026-11-25

### Added
- Deduplication of repeated skill and prompt template instructions during user-message retention while preserving each invocation's marked user text and raw arguments, paired with `pi-skill-templates` 0.1.6 (available on npm starting in 0.3.10)

## [0.3.6] - 2026-11-20

### Fixed
- Scoped user-message retention instructions in compaction prompts to messages eligible for retention (available on npm starting in 0.3.10)

## [0.3.5] - 2026-11-19

### Fixed
- Inlined token estimation helpers instead of importing internal `pi-ai/utils/estimate` paths so the extension loads without missing-module errors under `pi install` (available on npm starting in 0.3.10). Contributed by [@utkarpun](https://github.com/utkarpun)

## [0.3.4] - 2026-11-16

### Fixed
- Persisted completed required-reading checks across session reloads and subsequent turns

## [0.3.3] - 2026-11-14

### Fixed
- Tracked required-reading coverage by line ranges instead of whole files only, listing missing line ranges when blocking other tools and guiding bounded reads via `read` offsets/limits or `sed`

## [0.3.2] - 2026-11-14

### Added
- Optional required-reading enforcement after compaction (`enforceCompactionMandatoryReading`) and branch summaries (`enforceBranchMandatoryReading`), restricting non-reading tools until the agent reads every file listed in the latest summary's `<grounded-required-reading>` block into context
- `/reading-gate-off` command to suspend required-reading enforcement until the next compaction or branch summary

### Fixed
- Scoped required-reading enforcement to the latest summary on the active branch
- The npm package now includes the user-message retention, Codex checkpoint, and truncated-summary updates from 0.3.1

## [0.3.1] - 2026-11-10

### Added
- Optional verbatim user-message retention across compactions (`verbatimUserMessageTokens` and `verbatimUserMessageFlagChars`), saving the full text of shortened messages to `<sessionDir>/<sessionId>.verbatim/<contentHash>.txt` on disk (available on npm starting in 0.3.2)
- Carrying Codex checkpoint summaries across compactions (available on npm starting in 0.3.2)

### Changed
- Requires Pi 1.5.0 or newer and `@earendil-works/pi-ai` 1.1.0 or newer

### Fixed
- Rejected truncated compaction summaries instead of saving incomplete output (available on npm starting in 0.3.2)

## [0.3.0] - 2026-10-15

### Fixed
- Stopped printing `files-touched` live-tracking coverage gaps to the console

## [0.2.9] - 2026-10-12

### Changed
- **Breaking:** `includeFilesTouched` now accepts `"writer"` (default), `"writerAndReader"`, or `"off"` (either as a single string or an object with `inCompactionSummary` and `inBranchSummary`); boolean values (`true` / `false`) are no longer valid

### Fixed
- Updated the shared `files-touched` collector to ignore shell file-descriptor redirections, resolve relative shell paths after literal `cd`, track file tools called from `codemode` scripts, and expand a leading `~`
- The npm package now includes the extension updates from 0.2.2 through 0.2.8, including cross-provider Codex checkpoints, nested Code and Notebook tool tracking, registered-provider routing, and updated compaction prompts

## [0.2.8] - 2026-10-07

### Fixed
- Updated compaction prompts to preserve verification evidence and goal context (available on npm starting in 0.2.9)

## [0.2.7] - 2026-09-22

### Changed
- Raised Pi peer dependencies to `>=0.86.0`

### Fixed
- Routed summarization calls through Pi's model registry so presets can use models registered by other extensions such as `pi-claude` (available on npm starting in 0.2.9)

## [0.2.6] - 2026-09-17

### Fixed
- Sized portable summary chunks more conservatively to avoid exceeding summarizer context limits (available on npm starting in 0.2.9)

## [0.2.5] - 2026-09-07

### Added
- Nested Code and Notebook tool call tracking (`exec` and `wait` from `pi-codex-conversion`) in the shared `files-touched` collector (available on npm starting in 0.2.9)

### Changed
- Added `typebox` (`^1.3.7`) as a peer dependency

## [0.2.4] - 2026-09-05

### Fixed
- Honored configured `toolResultChars` limits when generating portable summaries (available on npm starting in 0.2.9)

## [0.2.3] - 2026-08-19

### Changed
- Strengthened compaction prompt templates and improved split-turn summarization handling (available on npm starting in 0.2.9)

### Fixed
- Rejected truncated portable summaries instead of emitting partial checkpoints (available on npm starting in 0.2.9)

## [0.2.2] - 2026-08-17

### Added
- Portable Codex checkpoints across providers for integration with `codex-compaction-coordinator` (available on npm starting in 0.2.9)

## [0.2.1] - 2026-08-17

### Added
- Codex `exec_command` and `apply_patch` file-activity tracking in the shared `files-touched` collector

### Changed
- Raised Pi peer dependencies to `@earendil-works/pi-ai` and `@earendil-works/pi-coding-agent` `>=0.84.0`

### Fixed
- Supported nullable provider headers in Pi 0.84
- The npm package now includes `largeContextPreset` and `toolResultChars` from 0.2.0

## [0.2.0] - 2026-07-28

### Added
- `largeContextPreset` rerouting when a summarization request exceeds the selected preset's context window (available on npm starting in 0.2.1)
- Configurable `toolResultChars` limit controlling how much text from each tool result the summarizer receives (available on npm starting in 0.2.1)

## [0.1.4] - 2026-05-07

### Changed
- Migrated Pi runtime dependencies to the `@earendil-works` package scope

## [0.1.3] - 2026-05-01

### Fixed
- Reduced false-positive file detections from shell syntax in the shared `files-touched` collector

## [0.1.2] - 2026-03-28

### Fixed
- Matched repeated compaction boundaries accurately when building cumulative manifests
- Updated compatibility for Pi 0.63.1

## [0.1.1] - 2026-03-25

### Changed
- Added a mutual-exclusion note to the README warning against running multiple compaction-override extensions simultaneously

## [0.1.0] - 2026-03-25

### Added
- Initial release: customizable compaction and `/tree` branch summaries with model presets, custom prompt templates, and deterministic `files-touched` manifests

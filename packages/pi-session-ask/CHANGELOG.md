# Changelog

## Unreleased

- When `session_entries` cannot read requested entry IDs, the error lists every one, grouped by cause: on another branch (with the last entry of that branch), outside the selected scope, or absent from the session.

## 0.4.0

- **Breaking:** `session_entries` replaces `session_read`. In prompts and scripts, use `session_entries({ entryId })` for one message. Scripts receive a page instead of a string: read `page.entries[0].text` and pass that entry's `nextOffset` as `offset` for more. The default budget is 12,000 characters including metadata (previously 4,000 characters of text).
- **Breaking (analyst prompts):** `codemode` (exposing `tools.session_entries`) replaces the analyst's `session_read`, `session_search`, `session_window`, `session_code`, `session_meta`, and `session_lineage` tools. Update custom `session-ask-analyst` prompt files to use `codemode` with `await tools.session_entries({})` and `session_answer`.
- `session_entries` supports relevance-ranked `keywords`, literal `query`, scans from `fromEntryId`, and batch reads by `entryIds` with optional `around` neighbors. `maxSearchResults` and `maxReadEntries` cap pages for both the main agent and analyst. Ranked search uses Node.js 22.19 or later with SQLite FTS5.
- `compactTools: true` shows tool status, result IDs and nested activity on assistant entries. Direct calls to `session_intent` and `session_entries` label their output as quoted history. After compaction, agents that can call `session_entries` get a prompt hint about `scope: "compacted"`. The fork hint appears only when the agent can call both `session_lineage` and `session_intent`.
- Each user message in `session_intent` includes `precedingAssistantEntryId` so you can inspect the nearest earlier assistant message behind a short reply.

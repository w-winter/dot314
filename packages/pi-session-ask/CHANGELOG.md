# Changelog

## 0.4.0

- **Breaking:** `session_entries` replaces `session_read`. In prompts and scripts, use `session_entries({ entryId })` for one message. Scripts receive a page instead of a string: read `page.entries[0].text` and pass that entry's `nextOffset` as `offset` for more. The default budget is 12,000 characters including metadata (previously 4,000 characters of text).
- **Breaking (analyst prompts):** `codemode` (exposing `tools.session_entries`) replaces the analyst's `session_read`, `session_search`, `session_window`, `session_code`, `session_meta`, and `session_lineage` tools. Update custom `session-ask-analyst` prompt files to use `codemode` with `await tools.session_entries({})` and `session_answer`.
- `session_entries` can also search by `query` or scan from the newest entry or `fromEntryId`, with `nextCursor` for additional pages. `maxSearchResults` and `maxReadEntries` now cap pages for both the main agent and the analyst.
- Each user message in `session_intent` includes `precedingAssistantEntryId` so you can inspect the nearest earlier assistant message behind a short reply.

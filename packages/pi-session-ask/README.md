# Session Ask for Pi (`pi-session-ask`)

Read user messages, compaction summaries, or exact entries from pre-compaction, parent-fork, or other Pi sessions, or delegate broader questions to an isolated analyst for a cited answer.

Session Ask reads Pi session files regardless of which provider or model answered in them (Codex, Claude, Antigravity, or others). Run `/session` in Pi to find the current file path.

## Install

Requires Pi 1.0 or later.

From npm:

```bash
pi install npm:pi-session-ask
```

From the dot314 git bundle (filtered install), add to `~/.pi/agent/settings.json` (or replace an existing unfiltered `git:github.com/w-winter/dot314` entry):

```json
{
  "packages": [
    {
      "source": "git:github.com/w-winter/dot314",
      "extensions": ["extensions/session-ask/index.ts"],
      "skills": [],
      "themes": [],
      "prompts": []
    }
  ]
}
```

## Usage

### Agent tools

- `session_intent` returns paginated user messages across the branch (including pre-compaction history) by default, or the latest compaction summary with `part: "summary"`, with no model call.
- `session_read` returns one message by exact Pi entry ID, with no model call. For a citation like `[#123] entryId=ba5eba11`, pass `ba5eba11` as `entryId` (`#123` is the rendered transcript position). Excerpts default to 4,000 characters and are capped by `toolResultMaxChars` (default 45,000). For longer messages, pass the returned `nextOffset` as `offset` or raise `maxChars`.
- `session_ask` runs an isolated analyst over the selected session and returns a conclusion, supporting quotes, and uncertainties. Session Ask verifies every quote against the cited entry ID, role, and source text before returning it. Use `session_read` when you want to verify a consequential interpretation directly against the original record.
- `session_lineage` walks `parentSession` headers (up to `maxDepth`, default `50`) and returns ancestor paths, nearest parent first.

```ts
session_intent({})
session_intent({ part: "summary" })
session_read({ entryId: "ba5eba11" })
session_ask({ question: "Which proposal did we approve, and why?" })
session_lineage({ maxDepth: 2 })
// Read another session through a specific entry
const parent = { sessionPath: "/path/to/parent.jsonl", atEntryId: "2f8a05f4" }
session_intent(parent)
session_read({ ...parent, entryId: "ba5eba11" })
```

### Session selection and scope

`session_intent`, `session_read`, and `session_ask` default to the current session's active branch (even in a fork or subagent). Pass another session's `.jsonl` path as `sessionPath` to read through its last recorded entry. Paths can start with `~/`.

Set `atEntryId` to include history through a specific entry. Only context edits (omissions and replacements) and compactions on the path to that entry apply. Use the same cutoff for messages, the summary, and any follow-up reads to see the same revisions.

`session_read` and `session_ask` also accept `scope`. You can combine `atEntryId` with `branch` or `compacted`, while `scope: "all"` and `leafId` require omitting `atEntryId`.

- `branch` (default): the full selected branch, marking entries replaced by a compaction summary as `compacted`.
- `compacted`: only the pre-compaction history on the selected branch (empty before the first compaction).
- `all`: includes alternative branches, intended for explicit cross-branch requests. Each distinct revision carries a representative `leafId`. Pass that `leafId` with `scope: "all"` when an entry differs across branches.

### Reading intent in pages

Direct `session_intent` calls return formatted text, and scripts (such as Pi's `codemode`) receive a structured page object with the same information. Each page identifies the session (`sessionId`) and the ending entry (`atEntryId`), and defaults to 12,000 characters. Raise `maxChars` up to `toolResultMaxChars` (45,000 by default). The limit covers headers and metadata, measured by JavaScript's `String.length`.

Pass `nextCursor` as `cursor` with the same `sessionPath` (if set) and `part` until the result has no `nextCursor`. The cursor keeps the original cutoff entry even if the session continues or changes branches.

- **Messages:** Pages move backward in time. Each `messages` array runs oldest to newest, so prepend each earlier page to reconstruct the conversation. If the opening message falls outside the first page, that page also includes an `openingMessage` preview. Iterate only `messages` to see each entry once. When a compaction exists on the selected path, message pages also include its `summaryEntryId`.
- **Summary:** Pages move forward. Join the `text` fields in order. The result names the compaction in `summaryEntryId`. If no compaction exists at the selected point, `summaryEntryId` and `text` are `null` (direct calls report that no compaction summary is present).

Each message includes its `entryId`, timestamp, text, and a `truncated` flag. User-role entries cover anything sent as a user turn, including pasted material and prompts injected by extensions. Session Ask keeps the beginning and end of long messages, and shortens Pi `/skill:<name>` blocks and template expansions that carry prompt-expansion metadata (such as those from [pi-skill-templates](https://www.npmjs.com/package/pi-skill-templates)). For any `truncated` item, call `session_read` with the same `sessionPath`, the page's `atEntryId`, and the item's `entryId`, then pass any returned `nextOffset` as `offset` to read the rest.

With `part: "summary"`, Session Ask returns the latest compaction summary on the selected path. For summaries created by [pi-grounded-compaction](https://www.npmjs.com/package/pi-grounded-compaction) with user-message retention enabled, it returns only the written brief (including any quotations inside it) and omits the appended copies of earlier user messages. Other compaction extensions may still include copied user messages inside their summaries.

### Slash command

From the Pi editor, run `/session-ask <question> [--path <file>] [--scope branch|compacted|all]`. The answer is displayed to you and filtered out of the agent's ongoing context, so paste any relevant parts into a message if you want the agent to use them in follow-ups.

## Pi codemode and PCC notebooks

All four tools work in Pi's `codemode` and in `exec` cells and shared notebook functions from [Pi Codex Conversion (PCC)](https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/main/pi/extensions/codex-conversion). Find them in `ALL_TOOLS`. Scripts receive a page object from `session_intent` and text from the other tools. Direct calls return readable text.

For example, find mentions of a deadline in the current session. Request larger pages and emit only matching excerpts:

```javascript
const source = { part: "messages", maxChars: 45000 };
let cursor;
do {
    const page = await tools.session_intent({ ...source, cursor });
    for (const message of page.messages) {
        const hit = message.text.toLowerCase().indexOf("deadline");
        if (hit >= 0) text({ entryId: message.entryId, excerpt: message.text.slice(hit, hit + 160) });
    }
    cursor = page.nextCursor;
} while (cursor);
```

Searching `session_intent` pages can miss text omitted from shortened messages. Check `message.truncated` and use `session_read` for an exact excerpt, or use `session_ask` to investigate across entries. Failed and blocked calls throw in scripts. If PCC reports a running cell during `session_ask`, call `wait` with its cell ID to collect the answer.

## Fork awareness

For a fork, handoff, or linked subagent with a `parentSession` header, Session Ask adds the parent path to the system prompt when `injectForkHintSystemPrompt` is enabled (the default). If a subagent launcher (such as [pi-interactive-subagents](https://github.com/w-winter/pi-interactive-subagents)) or handoff also supplies a parent entry ID at delegation, the agent can pass both values as `sessionPath` and `atEntryId` to read the parent's history through that point. The agent can call `session_lineage` to walk earlier ancestors.

## How it works

The analyst explores the transcript through search, exact entry reads, chronological windows, and JavaScript scripts inside Pi's Code Mode sandbox (`@earendil-works/pi-codemode`), where scripts can read only the selected transcript. Search covers complete tool arguments (including Code Mode scripts) and recorded tool-result text, returning the newest matches first with match-centered excerpts, role and tool filters, and cursor pagination.

The analyst treats compaction and branch summaries as secondary accounts. For checkpoints created by [pi-grounded-compaction](https://www.npmjs.com/package/pi-grounded-compaction), it reads the summary body alongside the IDs of retained user messages (with excerpt and reference labels) so it can inspect original entries directly by ID.

The `session_ask` tool result reports the analyst's token usage and estimated cost in `usage`. On success, `details` includes the structured answer, verified evidence, uncertainties, model, turn count, and duration.

## Configuration

To customize the extension, copy `config.json.example` to `config.json` beside `extensions/session-ask/index.ts` in the installed package:

- `injectForkHintSystemPrompt` (default `true`): adds the parent path and retrieval hint to the system prompt when a session has a `parentSession` header.
- `sessionAskModels` and `thinkingLevel` (default `medium`): Session Ask checks `sessionAskModels` in order, then the agent file's `model`, and selects the first registered model with configured authentication (or the current session model if none qualifies). For reasoning effort, it uses `thinkingLevel` on the selected `sessionAskModels` entry, then `thinking` in the agent file, then `thinkingLevel` in `config.json`. Pi handles authentication and sends each request through its model registry.
- `agentName` (default `session-ask-analyst`) or `agentPath`: loads a prompt file from `~/.pi/agent/agents/<agentName>.md` (or the given path, absolute or relative to `~/.pi/agent/agents/`). Frontmatter accepts `model` (`provider/id` or `provider:id`, e.g. `openai-codex/gpt-5.4-mini`) and `thinking` (or `thinking level`, e.g. `medium`, `high`, `max`). If the file is missing or unreadable, Session Ask falls back to a built-in prompt.
- `toolResultMaxChars` (default `45000`): caps `session_intent` pages, `session_read` excerpts, and analyst tool results.
- Analyst limits: `maxTurns` (default `18`), `maxSearchResults` (default `40`), `maxReadEntries` (default `80`, per window or script page), and `toolCallConcurrency` (default `6`).

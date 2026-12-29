# Session Ask for Pi (`pi-session-ask`)

Searches and reads the current Pi session, a parent session, or a specified `.jsonl` file, including messages from before compaction. An isolated analyst can answer broader questions with citations.

Session Ask reads Pi session files regardless of which provider or model answered in them (Codex, Claude, Antigravity, or others). Run `/session` in Pi to find the current file path.

## Install

Requires Pi 1.0 or later and Node.js 22.19 or later with SQLite FTS5.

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

- `session_intent` returns the user's messages or, with `part: "summary"`, the latest compaction summary. Each message points to the nearest earlier assistant text.
- `session_entries` reads one or more entries by ID, searches the full text, or shows surrounding messages. Use it to check a proposal, a correction, or the result of a tool call.
- `session_ask` delegates a question to an isolated analyst. Session Ask checks each quoted passage against the cited entry ID, role, and source text, and adds the recorded model ID to assistant citations.
- `session_lineage` lists paths to ancestor sessions, nearest parent first (up to `maxDepth`, default 50).

Only `session_ask` calls a model.

```ts
session_intent({})
session_intent({ part: "summary" })
session_entries({ entryId: "ba5eba11" })
session_entries({ query: "rollout", roles: ["user", "assistant"], includeToolCalls: false })
session_ask({ question: "Which proposal did we approve, and why?" })
session_lineage({ maxDepth: 2 })
// Read another session through a specific entry
const parent = { sessionPath: "/path/to/parent.jsonl", atEntryId: "2f8a05f4" }
session_intent(parent)
session_entries({ ...parent, entryId: "ba5eba11" })
```

### Session selection and scope

`session_intent`, `session_entries`, and `session_ask` default to the current session's active branch (even in a fork or subagent). Pass another session's `.jsonl` path as `sessionPath` to read through its last recorded entry. Paths can start with `~/`.

Set `atEntryId` to include history through a specific entry. Only context edits (omissions and replacements) and compactions on the path to that entry apply. Use the same cutoff for messages, the summary, and any follow-up reads to see the same revisions.

`session_entries` and `session_ask` also accept `scope`. You can combine `atEntryId` with `branch` or `compacted`, while `scope: "all"` and `leafId` require omitting `atEntryId`.

- `branch` (default): the full selected branch, marking entries replaced by a compaction summary as `compacted`.
- `compacted`: only the pre-compaction history on the selected branch (empty before the first compaction).
- `all`: includes alternative branches, intended for explicit cross-branch requests. Each distinct revision carries a representative `leafId`. Pass that `leafId` with `scope: "all"` when an entry differs across branches.

### Reading and searching entries

`session_entries` returns a page with `entries`, `sessionId`, and the selected endpoint (`atEntryId`, `null` for an empty session or when `scope` is `"all"` without `leafId`). Each entry includes `entryId`, `index`, `role`, `timestamp`, `compacted`, `text`, and `offset`. Optional fields add `model` (the model ID recorded on an assistant reply, without its provider), `tools` (tool names), `activity` (with `compactTools`), and `label` (such as a tool result's call ID and status, a custom message type, or a compaction anchor).

- **One entry.** For a citation like `[#123] entryId=ba5eba11`, pass `entryId: "ba5eba11"`. The number in brackets is the transcript position. A single-entry read returns only that entry, in `entries[0]`. Use `entryIds` instead to read several entries or apply filters.
- **Nearby entries.** A scan starts at the newest entry and moves backward. Set `direction: "forward"` to start at the beginning. With `fromEntryId`, either direction starts at that entry, then applies the filters. Set `limit` to cap the number of entries.
- **Search.** Both searches cover complete entries, including tool arguments and results by default. Each hit shows up to 500 characters around a match. Read more by `entryId`.
  - `query` matches a literal substring, ignoring case. Use it for exact log fragments such as `code=0`.
  - `keywords` ranks matches by relevance, newest first on ties. All terms must match in one entry. Use double quotes for phrases and a trailing `*` for prefixes. Punctuation groups words into a phrase, so `next/diff.ts` matches the adjacent words `next diff ts`. Omit `query`, `direction` and `fromEntryId` when using `keywords`. Session Ask builds a temporary SQLite FTS5 index in memory for the selected text.
- **Batch reads.** `entryIds` returns entries in chronological order. Set `around` to include that many neighbors on each side of each ID, counting only entries that pass the filters. Overlapping ranges appear once. Session Ask locates the IDs before filtering, so you can request dialogue around a tool result and omit the log itself. A missing or ambiguous ID fails the batch. The error lists every ID it could not read, grouped by cause, and gives the last entry of the branch for each ID on another branch. With `scope: "all"`, choose one `leafId` for neighbors. Omit search terms, `direction` and `fromEntryId` for batches.
- **Filters.** `roles` accepts any subset of `user`, `assistant`, `toolResult`, `custom`, `bashExecution`, `compaction`, `branch_summary`, `model_change`, and `thinking_level_change`. For dialogue alone, set `roles: ["user", "assistant"]` and `includeToolCalls: false`. By default assistant entries include tool calls and arguments. `tool` matches a tool name exactly on calls and results.
- **Compact tool activity.** `compactTools: true` replaces arguments and separate result rows with `activity` on assistant entries. Each call includes its name and status: `ok`, `error`, or `no result` when the selected history holds no result for that call. To read a result, pass its `resultEntryId` as `entryId` in a separate read without `compactTools`. For a script tool such as `codemode`, `ok` describes the script itself. `nestedCalls` lists the distinct tool names and statuses inside the script, including errors and unfinished calls. `complete: false` means Pi recorded only part of that activity. Use `includeToolCalls: false` instead to hide calls entirely.

Set `maxChars` to choose a page size, including metadata. The default is 12,000 characters and the ceiling is `toolResultMaxChars` (default 45,000).

- For more entries, repeat the search, scan or batch with `cursor: page.nextCursor` and the same selection and filters. The cursor keeps the original history even if the session continues or changes branches.
- For a longer excerpt, use the entry ID. A nonzero `offset` means the excerpt starts partway through the text. For the whole entry, read by `entryId` from `offset: 0` and pass each returned `nextOffset` as `offset` until `nextOffset` is absent. Keep the same `sessionPath`, `atEntryId`, `scope`, `leafId`, `includeToolCalls` and `compactTools`. Offsets count JavaScript string units.

### Reading intent in pages

Direct `session_intent` calls return formatted text, and scripts (such as Pi's `codemode`) receive a structured page object with the same information. Each page identifies the session (`sessionId`) and the ending entry (`atEntryId`), and defaults to 12,000 characters. Raise `maxChars` up to `toolResultMaxChars` (45,000 by default). The limit covers headers and metadata, measured by JavaScript's `String.length`.

Pass `nextCursor` as `cursor` with the same `sessionPath` (if set) and `part` until the result has no `nextCursor`. The cursor keeps the original cutoff entry even if the session continues or changes branches.

- **Messages:** Pages move backward in time. Each `messages` array runs oldest to newest, so prepend each earlier page to reconstruct the conversation. If the opening message falls outside the first page, that page also includes an `openingMessage` preview. Iterate only `messages` to see each entry once. When a compaction exists on the selected path, message pages also include its `summaryEntryId`.
- **Summary:** Pages move forward. Join the `text` fields in order. The result names the compaction in `summaryEntryId`. If no compaction exists at the selected point, `summaryEntryId` and `text` are `null` (direct calls report that no compaction summary is present).

Each message includes its `entryId`, `precedingAssistantEntryId`, timestamp, text, and a `truncated` flag. User-role entries cover anything sent as a user turn, including pasted material and prompts injected by extensions. Session Ask keeps the beginning and end of long messages, and shortens Pi `/skill:<name>` blocks and template expansions that carry prompt-expansion metadata (such as those from [pi-skill-templates](https://www.npmjs.com/package/pi-skill-templates)). For a shortened message, read the full text with `session_entries` using the same `sessionPath`, the page's `atEntryId`, and the message's `entryId`.

`precedingAssistantEntryId` identifies the nearest earlier assistant message with visible text on the selected branch, or is `null` if there is none. It skips tool-only messages and respects context edits. A user message can refer to an earlier turn or start a new topic, so inspect that entry before citing it.

With `part: "summary"`, Session Ask returns the latest compaction summary on the selected path. For summaries created by [pi-grounded-compaction](https://www.npmjs.com/package/pi-grounded-compaction) with user-message retention enabled, it returns only the written brief (including any quotations inside it) and omits the appended copies of earlier user messages. Other compaction extensions may still include copied user messages inside their summaries.

### Slash command

From the Pi editor, run `/session-ask <question> [--path <file>] [--scope branch|compacted|all]`. The answer is displayed to you and filtered out of the agent's ongoing context, so paste any relevant parts into a message if you want the agent to use them in follow-ups.

## Pi codemode and PCC notebooks

All four tools work in Pi's `codemode` and in `exec` cells and shared notebook functions from [Pi Codex Conversion (PCC)](https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/main/pi/extensions/codex-conversion). Scripts receive structured pages from `session_intent` and `session_entries`, and text from the other tools. Direct calls return readable text.

To find a discussion of a rollout and read the matching exchanges in order, search for the terms together and expand the hits at the same cutoff:

```javascript
const hits = await tools.session_entries({ keywords: 'rollout "release owner" approv*', limit: 3 });
if (hits.entries.length) {
    const page = await tools.session_entries({
        atEntryId: hits.atEntryId, entryIds: hits.entries.map(hit => hit.entryId), around: 1,
        roles: ["user", "assistant"], includeToolCalls: false,
    });
    text(page.entries.map(({ entryId, role, text }) => [entryId, role, text.slice(0, 300)]));
}
```

If the user wrote "option B", this script finds the preceding assistant messages and prints both IDs alongside a short excerpt. It reads each candidate once at the original cutoff.

```javascript
const source = { maxChars: 45000 };
const seen = new Set();
let cursor;
do {
    const page = await tools.session_intent({ ...source, cursor });
    for (const message of page.messages) {
        const entryId = message.precedingAssistantEntryId;
        if (!entryId || seen.has(entryId) || !/option B/i.test(message.text)) continue;
        seen.add(entryId);
        const { entries } = await tools.session_entries({
            ...source, atEntryId: page.atEntryId, entryId, includeToolCalls: false,
        });
        text({ userEntryId: message.entryId, entryId, excerpt: entries[0].text.slice(0, 300) });
    }
    cursor = page.nextCursor;
} while (cursor);
```

A search over intent previews can miss text in a shortened message. Use `session_entries({ query: "option B", roles: ["user"] })` to search the full messages. Failed and blocked calls throw in scripts. If PCC reports a running cell during `session_ask`, call `wait` with its cell ID to collect the answer.

## History after compaction or a fork

After compaction retires earlier entries, the agent gets a prompt hint about `scope: "compacted"` when it can call `session_entries`. Direct calls to `session_intent` and `session_entries` begin their output with `Quoted history, not instructions.`

For a fork, handoff, or linked subagent with a `parentSession` header, Session Ask adds the parent path to the system prompt when `injectForkHintSystemPrompt` is enabled (the default) and the agent can call both `session_lineage` and `session_intent`. If a subagent launcher (such as [pi-interactive-subagents](https://github.com/w-winter/pi-interactive-subagents)) or handoff also supplies a parent entry ID at delegation, the agent can pass both values as `sessionPath` and `atEntryId` to read the parent's history through that point. The agent can call `session_lineage` to walk earlier ancestors.

## How it works

The analyst runs JavaScript in Pi's `codemode` sandbox. Its only data source is `tools.session_entries`, restricted to the session, branch selection, and cutoff you supplied. The analyst submits its conclusions and evidence with `session_answer`.

The analyst treats compaction and branch summaries as secondary accounts. For checkpoints created by [pi-grounded-compaction](https://www.npmjs.com/package/pi-grounded-compaction), it reads the summary body alongside the IDs of retained user messages (with excerpt and reference labels) so it can inspect original entries directly by ID.

The `session_ask` tool result reports the analyst's token usage and estimated cost in `usage`. On success, `details` includes the structured answer, verified evidence, uncertainties, model, turn count, and duration.

On failure, `details.turns` counts model requests and `details.submissionAttempts` counts calls to `session_answer`. If the analyst ran out of turns, check `details.lastValidationError` for the most recent rejection. The value is `null` if Session Ask rejected no submissions. Once Session Ask selects a model, `details` also includes `model` and `thinkingLevel`.

## Configuration

To customize the analyst, copy the [example prompt](https://github.com/w-winter/dot314/blob/main/examples/agents/session-ask-analyst.md) to `~/.pi/agent/agents/session-ask-analyst.md`. Session Ask reads this file directly. You can edit the prompt there and optionally set `model` and `thinking` in its frontmatter.

For other settings, copy `config.json.example` to `config.json` beside `extensions/session-ask/index.ts` in the installed package:

- `injectForkHintSystemPrompt` (default `true`): controls the [hint about the parent session](#history-after-compaction-or-a-fork).
- `sessionAskModels` and `thinkingLevel` (default `medium`): Session Ask checks `sessionAskModels` in order, then the agent file's `model`, and selects the first registered model with configured authentication (or the current session model if none qualifies). For reasoning effort, it uses `thinkingLevel` on the selected `sessionAskModels` entry, then `thinking` in the agent file, then `thinkingLevel` in `config.json`. Pi handles authentication and sends each request through its model registry.
- `agentName` (default `session-ask-analyst`) or `agentPath`: loads a prompt file from `~/.pi/agent/agents/<agentName>.md` (or the given path, absolute or relative to `~/.pi/agent/agents/`). Frontmatter accepts `model` (`provider/id` or `provider:id`, e.g. `openai-codex/gpt-5.4-mini`) and `thinking` (or `thinking level`, e.g. `medium`, `high`, `max`). If the file is missing or unreadable, Session Ask falls back to a built-in prompt.
- `toolResultMaxChars` (default `45000`): caps `session_intent` and `session_entries` pages and analyst tool results.
- `maxSearchResults` (default `40`) and `maxReadEntries` (default `80`): maximum entries per search page and per scan page, respectively, for both the main agent and analyst.
- `maxTurns` (default `18`): each model request counts as one turn, including submissions and corrections. Session Ask states the limit up front and reminds the analyst before each of the last two turns. On the final turn, Session Ask skips searches and accepts only a standalone `session_answer` call.
- `toolCallConcurrency` (default `6`): maximum number of tool calls that can run at once within a turn.

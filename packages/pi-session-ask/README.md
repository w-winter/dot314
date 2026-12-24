# Session Ask for Pi (`pi-session-ask`)

Read messages from pre-compaction, parent-fork, or other Pi sessions by entry ID with `session_read`, or delegate broader questions to an isolated analyst with `session_ask`. Use `session_lineage` to list paths to parent and ancestor sessions from session headers.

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

- `session_read` returns one message by exact Pi entry ID, with no model call. For a citation like `[#123] entryId=ba5eba11`, pass `ba5eba11` as `entryId` (`#123` is the rendered transcript position). Excerpts default to 4,000 characters and are capped by `toolResultMaxChars` (default 45,000). For longer messages, pass the returned `nextOffset` as `offset` or raise `maxChars`.
- `session_ask` runs an isolated analyst over the selected session and returns a conclusion, supporting quotes, and uncertainties. Session Ask verifies every quote against the cited entry ID, role, and source text before returning it. Use `session_read` when you want to verify a consequential interpretation directly against the original record.
- `session_lineage` walks `parentSession` headers (up to `maxDepth`, default `50`) and returns ancestor paths, nearest parent first.

```ts
session_read({ entryId: "ba5eba11" })
session_ask({ question: "Which proposal did we approve, and why?" })
session_lineage({ maxDepth: 2 })
session_read({ sessionPath: "/path/to/parent.jsonl", entryId: "ba5eba11" })
```

When the agent invokes these tools directly, the results return in that turn.

### Session selection and scope

`session_read` and `session_ask` accept `sessionPath`, `scope`, and `leafId`. Both default to the live session's active branch. When you pass a `sessionPath` (paths accept `~` and `~/...`), the reader follows the branch ending at that file's last recorded entry. Each branch reflects its own context edits, including omissions and replacements.

- `branch` (default): the full selected branch, marking entries replaced by a compaction summary as `compacted`.
- `compacted`: only the pre-compaction history on the selected branch (empty before the first compaction).
- `all`: includes alternative branches, intended for explicit cross-branch requests. Each distinct revision carries a representative `leafId`. Pass that `leafId` with `scope: "all"` when an entry differs across branches.

### Slash command

From the Pi editor, run `/session-ask <question> [--path <file>] [--scope branch|compacted|all]`. The answer is displayed to you and filtered out of the agent's ongoing context, so paste any relevant parts into a message if you want the agent to use them in follow-ups.

## Pi codemode and PCC notebooks

Call all three tools directly in Pi or from a `codemode` script. If you use [Pi Codex Conversion (PCC)](https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/main/pi/extensions/codex-conversion), you can also call them from `exec` cells and shared notebook functions. Look up their names in `ALL_TOOLS`.

```javascript
text(await tools.session_read({ entryId: "ba5eba11", maxChars: 600 }));
text(await tools.session_lineage({ maxDepth: 2 }));
text(await tools.session_ask({ question: "What did we decide about X?" }));
```

Scripts receive text on success. A failed or blocked call throws an error. If PCC reports a running cell during `session_ask`, call `wait` with its cell ID to collect the answer.

## How it works

The analyst explores the transcript through search, exact entry reads, chronological windows, and JavaScript scripts inside Pi's Code Mode sandbox (`@earendil-works/pi-codemode`), where scripts can read only the selected transcript. Search covers complete tool arguments (including Code Mode scripts) and recorded tool-result text, returning the newest matches first with match-centered excerpts, role and tool filters, and cursor pagination.

The analyst treats compaction and branch summaries as secondary accounts. For checkpoints created by [pi-grounded-compaction](https://www.npmjs.com/package/pi-grounded-compaction), it reads the summary body alongside the IDs of retained user messages (with excerpt and reference labels) so it can inspect original entries directly by ID.

The `session_ask` tool result reports the analyst's token usage and estimated cost in `usage`. On success, `details` includes the structured answer, verified evidence, uncertainties, model, turn count, and duration.

## Configuration

To customize the extension, copy `config.json.example` to `config.json` beside `extensions/session-ask/index.ts` in the installed package:

- `injectForkHintSystemPrompt` (default `true`): inject a minimal fork-lineage note into the system prompt when a `parentSession` header is present so the agent calls `session_lineage` before `session_read` or `session_ask`.
- `sessionAskModels` and `thinkingLevel` (default `medium`): Session Ask checks `sessionAskModels` in order, then the agent file's `model`, and selects the first registered model with configured authentication (or the current session model if none qualifies). For reasoning effort, it uses `thinkingLevel` on the selected `sessionAskModels` entry, then `thinking` in the agent file, then `thinkingLevel` in `config.json`. Pi handles authentication and sends each request through its model registry.
- `agentName` (default `session-ask-analyst`) or `agentPath`: loads a prompt file from `~/.pi/agent/agents/<agentName>.md` (or the given path, absolute or relative to `~/.pi/agent/agents/`). Frontmatter accepts `model` (`provider/id` or `provider:id`, e.g. `openai-codex/gpt-5.4-mini`) and `thinking` (or `thinking level`, e.g. `medium`, `high`, `max`). If the file is missing or unreadable, Session Ask falls back to a built-in prompt.
- `maxTurns` (default `18`), `maxSearchResults` (default `40`), `maxReadEntries` (default `80`, per window or script page), `toolResultMaxChars` (default `45000`, caps analyst tool results and `session_read` excerpts), and `toolCallConcurrency` (default `6`).

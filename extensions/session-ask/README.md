# Session Ask & Session Lineage

A Pi extension that lets the agent or user ask questions about a Pi session JSONL file without loading that history into the current model context.

By default, the analyst reads the **current Pi session**, including pre-compaction entries. To ask about another session, pass the path to a JSONL file written by Pi. Run `/session` in Pi to find that path.

`--path` and `sessionPath` support `~` and `~/...` (expanded to `$HOME`).

Requires Pi 1.0 or later. The analyst runs in isolation and uses Pi's model registry.

## Usage (defaults to current session)

### Slash command

```text
/session-ask <question>                                # current session
/session-ask <question> --path /path/to/session.jsonl  # any session file (e.g. find the path in /resume -> Ctrl+P)
```

If you run the `/session-ask ...` slash command yourself, the output is shown to you but filtered from the agent's ongoing context; copy/paste the relevant parts into a normal message if you want the agent to incorporate it in follow-ups

### LLM tools (agent-invocable)

If the extension is enabled, the agent can invoke:

```ts
// Check whether this session is a fork (and get parent session path(s))
session_lineage({ maxDepth: 50 })  // authoritative: do not guess

// Ask about current session (default)
session_ask({ question: "What did we decide about X?" })

// Ask about a parent/other session
session_ask({ question: "...", sessionPath: "/path/to/session.jsonl" })
```

If the agent invokes the `session_ask(...)` tool, they see the tool output in that turn and can use it immediately.

## Code and Notebook modes

[pi-codex-conversion](https://github.com/IgorWarzocha/howaboua-pi-stuff/tree/main/packages/pi-codex-conversion) exposes both session tools inside `exec` when Code or Notebook Mode is active:

```javascript
const lineage = await tools.session_lineage({ maxDepth: 50 });
const answer = await tools.session_ask({ question: "What did we decide about X?" });
```

`pi-codex-conversion` is optional. Both tools remain available as ordinary top-level Pi tools.

## Fork-awareness

If a session was created by forking (`/branch`, handoff flows, etc.), Pi records `parentSession` in the session header.

When `injectForkHintSystemPrompt` is enabled (default), the extension injects a token-minimal fork note into the agent's system prompt. This is useful if:
- your work often spans multiple forks and you want the model to reliably discover relevant prior context
- you want the model to be nudged toward calling `session_lineage` → `session_ask` rather than guessing

You may want to disable it otherwise.

## How it works

The extension:
1. Determines the session file (default: current session via `ctx.sessionManager.getSessionFile()`)
2. Labels each rendered entry with its `[#123]` index and Pi entry ID when available. Include the ID in your question to locate a message referenced by a compaction summary.
3. Gives the isolated analyst tools to inspect session metadata, search the transcript and read entries by index. The analyst can also use `session_code` to filter or compare entries with JavaScript in Pi's Code Mode sandbox. Scripts can only read the selected transcript.
4. Returns the analyst's answer and citations.

Search and scripts can inspect the full text Pi recorded for tool results. `maxReadEntries` sets the page size for scripts and the maximum number of entries per read. `toolResultMaxChars` limits how much text each tool returns to the analyst.

## Configuration

Create `config.json` next to `index.ts` (see `config.json.example`).

Relevant fork-lineage option:
- `injectForkHintSystemPrompt`: inject a minimal fork note into the system prompt so the agent is nudged to use `session_lineage`

Customizing the subagent:

1) Set `sessionAskModels` and `thinkingLevel` in `config.json`. Session Ask selects the first model with configured authentication from the list, then considers the agent model and finally the current model. It uses the selected model's `thinkingLevel` if specified, otherwise the agent file's level or the default in `config.json`. Pi handles authentication and sends the request.

2) Point at an agent definition in `~/.pi/agent/agents/` (recommended if you want to tune prompts without touching the ts file):
- `agentName`: loads `~/.pi/agent/agents/<agentName>.md`
- `agentPath`: absolute path, or relative to `~/.pi/agent/agents/`

Agent files can optionally include frontmatter keys like:
- `model: <provider>:<id>` (e.g. `openai-codex:gpt-5.1-codex-mini`)
- `thinking level: medium`

If the agent file is missing/unreadable, the extension falls back to a built-in default system prompt.

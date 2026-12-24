# Session Ask for Pi (`pi-session-ask`)

Ask questions about a Pi session JSONL file (including pre-compaction history) without loading that history into your current model context.

Use a Pi session file even when the model runs through Codex, Claude, or Antigravity. If a compaction summary names a Pi entry ID, include it in your question.

The analyst can search recorded tool results and use JavaScript to compare entries. Session Ask uses Pi's Code Mode sandbox (`@earendil-works/pi-codemode`) to restrict scripts to the selected transcript. Only the script output goes back to the analyst.

Provides:
- `session_ask({ question, sessionPath? })`
- `session_lineage({ sessionPath?, maxDepth? })`
- Slash command wrapper: `/session-ask ...`

## Install

Requires Pi 1.0 or later.

From npm:

```bash
pi install npm:pi-session-ask
```

From the dot314 git bundle (filtered install):

Add to `~/.pi/agent/settings.json` (or replace an existing unfiltered `git:github.com/w-winter/dot314` entry):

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

## Analyst configuration

To customize the analyst, copy `config.json.example` to `config.json` beside `extensions/session-ask/index.ts` in the installed package. The default agent file is `~/.pi/agent/agents/session-ask-analyst.md`.

Session Ask checks `sessionAskModels` in order, then the agent file's `model`. It selects the first registered model with authentication configured. If none qualifies, it uses the current session model.

For reasoning effort, Session Ask uses the first available setting: `thinkingLevel` on the selected `sessionAskModels` entry, `thinking` in the agent file, or `thinkingLevel` in `config.json` (default `medium`).

The analyst can search the full text of recorded tool results. `maxReadEntries` limits entries per read or script page (default `80`). `toolResultMaxChars` limits the text returned to the analyst per tool call (default `45000` characters).

## Code and Notebook modes

[pi-codex-conversion](https://github.com/IgorWarzocha/howaboua-pi-stuff/tree/main/packages/pi-codex-conversion) exposes both tools inside `exec` when Code or Notebook Mode is active:

```javascript
const lineage = await tools.session_lineage({ maxDepth: 50 });
const answer = await tools.session_ask({ question: "What did we decide about X?" });
```

`pi-codex-conversion` is optional. Both tools remain available as ordinary top-level Pi tools.

## Notes

- If the *agent* invokes the `session_ask(...)` tool, the model sees the tool output in that turn
- If you run the `/session-ask ...` command yourself, the output is shown to you but is not kept in the agent's context; copy/paste relevant parts if you want the agent to use them in follow-ups


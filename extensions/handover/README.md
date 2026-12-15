# handover

A Pi extension that generates a rich handover / rehydration message, then creates a child session linked to the current one (the child starts with none of the parent's messages) and pre-fills the child session's editor with the handover draft.

Quick workflow for resetting the context window, while recording the session's lineage (so tools like `session_lineage` / `session_ask` can find ancestors, and so Pi's `/resume` picker visually displays the lineage across handovers), and continuing with a high-signal 'what we did + where to go next' message.

Borrowing heavily from [pasky/pi-amplike](https://github.com/pasky/pi-amplike) and [damianpdr/pi-handoff](https://github.com/damianpdr/pi-handoff) (both inspired by Amp's /handoff feature), and [mitsuhiko's handoff prompt](https://github.com/mitsuhiko/agent-stuff/blob/main/commands/handoff.md), `handover` adds a few other constraints and features:

- **Agent-generated draft (not `complete()`)**: generates the handover draft by sending a normal user message to the current session's agent (`pi.sendUserMessage(...)`), then extracting the assistant reply. This avoids a separate direct LLM call and uses the model you're already running.
- **Linked child session (lineage-preserving)**: creates the child with `ctx.newSession({ parentSession })`, which records the current session file as the child's parent, so the lineage is preserved.
- **Race-hardened draft extraction**: waits for a quiescent session (`ctx.isIdle()` + `!ctx.hasPendingMessages()`), embeds a per-run nonce in the generation prompt, and extracts the assistant message following that nonce-marked user entry.
- **Structured continuation prompt**: uses a more opinionated handover prompt that separates verified status, decisions, surprises, rejected paths, observed facts vs inferences, mandatory reading, and concrete next steps, with guardrails against exhaustive file-list restatements
- **Compaction-history addendum**: when the current branch has been compacted more than once, the compaction summary before the latest one is included in full in an addendum, labeled as such and without the files-touched list that grounded-compaction may have appended to it. The drafting model already has the latest summary and any branch summaries in its context, and is told to take from them what the handover sections ask for and the next agent still needs, because the child session starts without them.
- **Files touched list**: deterministically computes a files-touched block from the same branch-history logic as [`files-touched`](../files-touched.ts), including explicit read/write/edit/move/delete markers across native Pi tools, `rp`, and `rp_exec`, presents that to the handover-generating model as a recall aid, and, when configured, also appends it to the child-session draft (see [Configuration](#configuration)).
- **User-editable overrides**: supports `config.json` (auto-submit countdown and files-touched audience) and `prompt.md` (style guide) without editing TypeScript.
- **Designed to pair with `session-ask`**: because the child session records its parent (`parentSession`), the [`session-ask/`](../session-ask/) extension can (optionally, via its own config) inject a minimal "Fork lineage" hint into the child's system prompt, including the parent session path, so the agent can quickly call `session_ask`/`session_lineage` to consult parent history as needed.

## Features

The files-touched list covers supported tools run inside pi-codex-conversion Code and Notebook `exec` calls, calls completed through `wait`, and literal `rp-cli`/`rpce-cli` shell commands. Live nested tracking requires pi-codex-conversion 3.0.30 or newer. When file evidence is missing, the files-touched list includes only the confirmed operations. See [Files Touched coverage](../../packages/pi-files-touched/README.md#what-it-tracks) for supported commands and limits.

- `/handover [purpose]`
  - purpose is optional (defaults to "continue from current milestone/state")
  - generates a handover draft using the **current session model** (no separate model selection)
  - gives the drafting model a files-touched list derived from the same logic as [`files-touched`](../files-touched.ts), unless `includeFilesTouched` is `"off"`
  - creates a child session linked to the current one and switches into it
  - pastes the handover draft into the child session editor, with the same files-touched list appended verbatim when `includeFilesTouched` is `"writerAndReader"`
  - optional auto-submit countdown (cancelled by typing or `Esc`; `Enter` submits normally)

## Installation

1. Copy this extension folder to:

   - `~/.pi/agent/extensions/handover/`

2. From [`extensions/_shared/`](../_shared/), copy `files-touched-core.ts`, `files-touched-contract.ts`, `files-touched-nested.ts`, and `grounded-compaction-record.ts` to `~/.pi/agent/extensions/_shared/`.

3. Run `/reload` in Pi (or restart Pi)

## Usage

### Slash command

```text
/handover
/handover begin by focusing on the second failing test
```

Notes:
- If you omit the purpose, `handover` uses a default "continue from current milestone/state" purpose and does **not** prompt
- The handover **generation prompt** is sent as a normal user message in the *parent* session before the child session is created (so it will appear in that session's history)
- The generated draft is inserted into the **child session editor**
- Auto-submit:
  - cancelled by typing anything or hitting `Esc`
  - `Enter` submits immediately

## Configuration

### Auto-submit countdown (`config.json`)

Create `config.json` next to `index.ts` (see `config.json.example`):

```json
{ "autoSubmitSeconds": 10 }
```

- `autoSubmitSeconds: 0` disables auto-submit entirely

### Files-touched list (`includeFilesTouched`)

The files-touched list records each file the parent session read, wrote, edited, moved, or deleted. The *writer* is the model that drafts the handover in the parent session, and the *reader* is the model in the child session that receives the draft.

- `"writer"` (default): the writer gets the list as reference and is told to name the files that matter in the draft. The child draft contains no list.
- `"writerAndReader"`: the writer gets the list, and the same list is appended verbatim to the child draft.
- `"off"`: no list is built.

```json
{ "autoSubmitSeconds": 10, "includeFilesTouched": "writer" }
```

If `config.json` cannot be read or parsed, or `includeFilesTouched` has any other value (including `true` or `false`), `/handover` shows an error and stops before drafting.

### Prompt/style override (`prompt.md`)

By default, the extension uses an embedded style guide.

To customize without editing TypeScript, create:

- `~/.pi/agent/extensions/handover/prompt.md`

You can start from:

- `~/.pi/agent/extensions/handover/prompt.md.example`

## How it works

1. Loads `config.json` (stopping with an error if it is invalid), waits for the session to go quiescent, then snapshots the current branch history
2. Unless `includeFilesTouched` is `"off"`, builds a files-touched list from session tool-call/tool-result history using the same collector as `/files-touched`, including explicit `R/W/E/M/D` markers and best-effort bash-derived move/delete detection, then cleans up aliases for handover presentation
3. Builds an instruction prompt ("generate a single rich handover / rehydration message…") + style guide + that files-touched block (when built), telling the model not to emit its own exhaustive file list or title, and whether the list will be appended to the draft
4. If the current branch has been compacted more than once: adds a **previous-compaction addendum** with the full summary before the latest one, without its files-touched list
5. Sends that prompt as a normal user message (`pi.sendUserMessage(...)`) so the current session model produces the draft
6. Waits for the assistant response and extracts the draft, including when generation takes longer than five minutes
7. Normalizes the draft, prefixes a stable title, and appends the same files-touched block when `includeFilesTouched` is `"writerAndReader"`
8. Creates the child session with `ctx.newSession({ parentSession })`, pre-fills its editor with the draft, and starts the countdown (if enabled)

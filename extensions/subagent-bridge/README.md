# subagent-bridge

A Pi extension that gives spawned subagents short, stable handles usable with `subagent_resume` and `intercom`, so the orchestrator can address them without passing full `.jsonl` paths or session UUIDs. Each child receives its current parent's session ID for messaging over intercom.

Requires [`pi-interactive-subagents`](https://github.com/w-winter/pi-interactive-subagents) and `pi-intercom`.

## Usage

### From the orchestrator

Every subagent you launch or resume in this session gets a handle derived from its display name (`Idle Worker` → `idle-worker`, `Scout: DB` → `scout-db`, a second `Scout: DB` → `scout-db-2`). The list is built from what this session has actually observed; it does not come from agent definitions on disk.

Resume a known child by handle:

```ts
subagent_resume({ sessionPath: "idle-worker" })
```

Steer or check in with a running child over intercom:

```ts
intercom({ action: "send", to: "@idle-worker", message: "Run the review workflow next" })
```

### From the child

Copy the parent's full session ID from the **Subagent bridge** hint into `to`. The hint refreshes before each run and uses the new parent's ID after a resume. Replace `<parent-session-id>` below with that ID:

```ts
intercom({ action: "send", to: "<parent-session-id>", message: "Finished the parsing pass" })
intercom({ action: "ask",  to: "<parent-session-id>", message: "Should I include draft PRs?" })
```

Inside a Code Mode `exec` cell, use `tools.intercom` with the same ID. Full IDs identify the parent even when sessions share a display name. Direct Pi tool calls also accept the `@parent` alias through Pi's tool-call hook.

Use `send` for a status update or `ask` to wait for an answer. Intercom keeps the child session open.

### Automatic final-report fallback

If a child session reaches `agent_end` and its **last assistant turn** was not immediately replying to a user message and did not itself call `intercom({ action: "send"|"ask", to: "<parent-session-id>", ... })`, `subagent_done`, or `caller_ping`, `subagent-bridge` sends that last assistant text to the parent automatically.

This is a safety net for cases where a subagent clearly finished but, for some reason or another, did not report back to the orchestrator/parent. The forwarded message is sent under a `... via subagent-bridge` sender name so it does not pretend to be the live child session, and when the child handle is known it appends a short separated footer telling the orchestrator how to reply via that child's normal `@handle` intercom path.

Replying directly to the forwarded intercom message also works for up to 10 minutes while the same child session remains active; `subagent-bridge` keeps that forwarding relay alive briefly so the intercom reply hint is not a dead end.

It is suppressed when:
- the child is in `auto-exit` mode (`PI_SUBAGENT_AUTO_EXIT=1`)
- the final assistant turn was immediately preceded by a user message
- the run was aborted
- the user took over interactively before the run ended
- there is no resolved parent binding

Disable it in `config.json` if you want purely explicit reporting:

```json
{
  "autoReportToParentOnAgentEnd": false
}
```

## State files

- `subagent-bridge/<parentSessionId>/registry.json`, relative to the parent session file's directory: handle map for one orchestrator session
- `<childSessionFile>.subagent-bridge.json`: a child's current parent binding

Both regenerate on the next successful launch or resume, so deleting them is safe.

## Notes

- Handles are parent-local: stable within one orchestrator session and across its reloads and resumes, not a global namespace. If two different orchestrators later resume the same child, each keeps its own handle for it.
- A brand-new child may start before the parent writes the child binding. The parent session ID appears in the extension hint on the next run after that binding is written.
- `pi-intercom` still treats duplicate explicit session names as ambiguous; give the orchestrator a unique name when it matters.

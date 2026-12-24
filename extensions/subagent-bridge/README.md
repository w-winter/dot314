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

Both direct Pi calls and `tools.intercom` in Codex Conversion's `exec` accept `@parent` and `@<child-handle>`. The bridge resolves them to full session IDs, so sessions can share a display name.

Use `send` for a status update or `ask` to wait for an answer. Intercom keeps the child session open.

### Automatic final reports

At the end of a run, the bridge sends the child's final assistant text to its current parent through Intercom. The report comes from the child session. To follow up, use `send` with the child's handle, such as `@idle-worker`, or its full session ID. Use `reply` to answer a pending `ask`.

The bridge skips the report when:

- The final assistant turn already messaged the parent through Intercom or called `subagent_done` or `caller_ping`.
- The final assistant turn immediately followed a user message or contained no text.
- The child is in auto-exit mode (`PI_SUBAGENT_AUTO_EXIT=1`).
- Pi marked the run as aborted or the user took over interactively.
- The child has no parent binding.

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

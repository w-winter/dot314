# codex-compaction-coordinator

Coordinates native compaction and cross-provider history portability for models whose provider is `openai-codex` and API is `openai-codex-responses` (called **Codex models** below).

Requires Pi 1.8.0 or later.

The coordinator depends on two integrations:

- [howaboua's `@howaboua/pi-codex-provider`](https://www.npmjs.com/package/@howaboua/pi-codex-provider) 0.0.1 or later creates and replays encrypted OpenAI Responses V2 checkpoints through Pi's normal compaction pipeline. Install it with `pi install npm:@howaboua/pi-codex-provider`.
- [`grounded-compaction`](../grounded-compaction/README.md) is required to create portable plaintext summaries when another provider needs visible history covered by a native checkpoint.

Aside: the other compaction-related extension in this repo, [`model-aware-compaction`](../model-aware-compaction/README.md), isn't a coordinator dependency. That extension independently changes when Pi begins compaction for whichever extension, or Pi's native logic, owns the compaction lifecycle at runtime.

## Behavior

For Codex models, the compaction method selected in `/openai-codex context` determines which extension writes the summary:

- **Pi summary** uses grounded-compaction, including its model presets, prompt, file tracking, user-message retention, and required reading. The coordinator shares that result with pi-codex-provider so it can reuse the summary even when another extension handles account rotation.
- **Codex V2** and **Both** use pi-codex-provider when its native compaction is active.

After changing the compaction method, run `/reload`. The coordinator reads the provider's effective global and trusted project settings at session start and cancels compaction if the saved method changes before reloading.

If Pi summary is selected and the latest checkpoint is encrypted with no readable summary, pi-codex-provider handles the next compaction to convert it to text. Grounded-compaction handles subsequent compactions. A checkpoint that already contains a readable summary, such as one created with Both, can be summarized by grounded-compaction directly.

Keep the coordinator enabled when using Pi summary. Its portability and prewarming features process encrypted checkpoints from earlier sessions and earlier compaction-method selections.

On the first request after switching to another provider, the coordinator creates any missing portable summaries for the current history. Grounded-compaction uses its configured `defaultPreset` to summarize the visible session history in chronological chunks. When grounded-compaction's `includeFilesTouched.inCompactionSummary` is `"writer"` or `"writerAndReader"`, the summarizer receives the cumulative files-touched manifest through that checkpoint, and with `"writerAndReader"` each portable summary also includes it. Messages after the checkpoint remain in the visible tail and are excluded from the manifest.

Grounded-compaction's `toolResultChars` setting controls tool-result text before the coordinator divides the transcript into chunks. `null` keeps the full text; a positive integer caps each result. The setting is read when summarization starts. Completed portable summaries are reused after a setting change.

Interrupted summarization resumes from the last completed chunk. If a changed `toolResultChars` setting alters an unfinished checkpoint's input text, that checkpoint restarts from the preceding complete summary. The non-Codex request receives one complete cumulative summary followed by the exact visible messages after the latest checkpoint.

Portable summary input includes recorded thinking, assistant text, tool calls, and tool results.

Completed model-generated portable summaries appear in the transcript as expandable portable compaction cards. Only complete summaries are shown.

Later requests reuse the saved summary without another summarizer call. A saved summary can also be reused after resuming a session or using `/tree` when the selected branch has the same checkpoint and summarized visible history. A later native checkpoint summarizes only newly covered visible history. Later portable summaries continue from the latest plaintext summary created by Pi or grounded-compaction when one exists.

Switching back to a Codex model uses the checkpoint extension's native replay instead of the plaintext summary.

When grounded-compaction later compacts the session on another provider, it continues from the complete portable summary, because the checkpoint itself holds no readable text. The new compaction then replaces the checkpoint in that branch's context, so later requests on the branch no longer need the portable summary.

## Portability modes

Portability defaults to `lazy`. Use these commands for the current session:

- `/codex-portability lazy` creates portable summaries only when a non-Codex request needs them.
- `/codex-portability prewarm` starts catching up existing checkpoints immediately and precomputes future checkpoints in the background as soon as they are persisted.
- `/codex-portability status` reports the mode, how many checkpoints have complete summaries, current work, summaries waiting to be saved, and the latest error.

The selected mode is session-wide and remains active when navigating with `/tree`. Portable summaries remain branch-specific and are reused only when their checkpoint and summarized visible history match the selected branch.

Prewarming runs in the background without delaying active Codex requests. A non-Codex switch joins work already in progress and waits only for unfinished work. Switching to `lazy` stops new background calls, while completed results are saved automatically.

Prewarming while a Codex model is active requires grounded-compaction's `defaultPreset` to name a configured preset. The `current` preset can't summarize while a Codex model is active.

## Costs and failure policy

Creating a portable summary may require one or more grounded-compaction model calls on the first non-Codex request or after a later checkpoint. In `prewarm` mode those calls can occur before another provider needs the summary. Usage and cost are recorded with the portable summary rather than added to the active assistant turn. Reusing a complete summary doesn't call the summarizer.

Branches without current V2 checkpoints pass through unchanged. If a non-Codex model needs history covered by a native checkpoint but grounded-compaction is unavailable or summarization can't complete, the coordinator blocks the request rather than sending incomplete history. A background prewarm failure doesn't block the active Codex request; status reports the failure, and a later non-Codex request is blocked if the summary remains unavailable. After cancellation, a later attempt resumes from completed work.

Grounded-compaction cancels a compaction on another provider while the latest checkpoint's portable summary is incomplete, because summarizing without it would drop the history the checkpoint covers. That happens only before the first request after switching away from a Codex model, or after summarization failed. A cancelled automatic compaction doesn't stop the pending request, which creates the summary, so the next automatic compaction proceeds. After a cancelled `/compact`, send a message or run `/codex-portability prewarm`, then run `/compact` again.

Portable summaries can include only messages and summaries visible in the session history. Information stored solely inside an opaque OpenAI checkpoint remains available to compatible Codex models but can't be recovered into plaintext for another provider.

## Context-hook ordering

The coordinator and checkpoint extension may load in either order because the coordinator discovers persisted checkpoints directly. During cross-provider portability, the coordinator rebuilds outgoing context from the active branch and replaces changes made by earlier context hooks. Load extensions that add messages through Pi's context hook after the coordinator when those messages must appear in cross-provider requests.

## Installation

Install [pi-codex-provider](https://www.npmjs.com/package/@howaboua/pi-codex-provider) and [Grounded Compaction](../grounded-compaction/). The coordinator isn't in the dot314 [Git package](../../package.json), so load it from a local checkout of this repository. For one session, run this from the repository root:

```bash
pi -e ./extensions/codex-compaction-coordinator/index.ts
```

For regular use, add the absolute path to `extensions/codex-compaction-coordinator/index.ts` to the top-level `extensions` array in `~/.pi/agent/settings.json`.

## Tests

Run the coordinator tests from the repository root:

```bash
node --experimental-test-module-mocks --test extensions/codex-compaction-coordinator/*.test.ts
```

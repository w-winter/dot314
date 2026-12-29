# pi-claude-bridge

pi-claude-bridge is a Pi model provider backed by a logged-in Claude Code account through the Claude Agent SDK. Pi manages the terminal interface, tools, and conversation history while Claude Code handles model requests.

Requires Pi 1.5.0 or later and Node.js 22.19.0 or later. On Node.js 26, install 26.15.1 or later.

This is a fork of [vanillagreen's `@vanillagreen/pi-claude-bridge` in Kendex](https://github.com/vanillagreencom/kendex/tree/main/pi-extensions/pi-claude-bridge), which descends from [Eli Dickinson's `pi-claude-bridge`](https://github.com/elidickinson/pi-claude-bridge). Further tool, stream, and session improvements are developed with [nicobailon](https://github.com/nicobailon/). See [Differences from Kendex upstream](#differences-from-kendex-upstream) for the comparison.

## How it works

The bridge translates each Pi model request into a Claude Code query through the Claude Agent SDK and converts Claude Code's streamed text, thinking, and tool calls back into Pi events.

### Architecture

```
┌─ Pi ──────────────────────────────────────────────────────────────────┐
│                                                                       │
│   Pi's agent loop                  ┌────────────────────────────────┐ │
│   (TUI, tools, history)            │ pi-claude-bridge               │ │
│                                    │ a Pi model provider            │ │
│        model request ─────────────►│                                │ │
│                                    │ · builds the system prompt     │ │
│        text, tool calls ◄──────────│ · pairs each Pi session with   │ │
│                                    │   a Claude Code session        │ │
│                                    │ · offers Pi's tools to Claude  │ │
│                                    │   Code over MCP                │ │
│                                    └───────────────┬────────────────┘ │
└────────────────────────────────────────────────────┼──────────────────┘
                                                     │ Claude Agent SDK
┌─ claude  (Claude Code, a child process) ───────────▼──────────────────┐
│  signed in with your Claude account · its built-in tools are off      │
│  sees Pi's tools as mcp__custom-tools__read, …__bash, …               │
│  keeps its transcript under ~/.claude/projects/                       │
└────────────────────────────────────────────────────┬──────────────────┘
                                                     ▼
                                               Anthropic API
```

### Turn lifecycle

```
                  Pi                      bridge                 Claude Code
                  │                         │                         │
 your prompt      ├── prompt ──────────────►│                         │
                  │                         ├── start or resume ─────►│
                  │◄── text, thinking ──────┤◄── streamed reply ──────┤
                  │◄── tool call: bash ─────┤◄── MCP call: bash ──────┤ waits
 Pi runs bash     │                         │                         │   ⋮
 (you may steer)  │                         │                         │   ⋮
                  ├── result (+ steer) ────►├── steer, then result ──►│ goes on
                  │◄── final text ──────────┤◄── rest of the reply ───┤
 reply done       │                         │                         │
```

One Claude Code query normally spans an entire turn. While Pi runs a tool, Claude Code waits on that MCP call. When possible, the bridge sends your steering message to Claude Code in the same query before returning the tool result. Otherwise, it queues the message for a follow-up query. If Pi changes the system instructions mid-turn, the bridge restarts with the current prompt and completed tool results before Claude replies, which can reduce cache reuse. If Claude Code executed connector or other internal calls absent from Pi's history, the bridge stops with an error because it cannot replay those calls safely.

### Tool forwarding

Claude Code's built-in file, shell, and web tools stay disabled. Pi exposes its active tools through an in-process MCP server named `custom-tools` and handles calls to those tools. Claude Code runs its own internal tools and any enabled claude.ai connectors (see [Connectors](#connectors)).

```
 Pi tool             served to Claude as                              back in Pi
 ─────────────────   ──────────────────────────────────────────────   ──────────────
 read                mcp__custom-tools__read                          read
 my_tool             mcp__custom-tools__my_tool                       my_tool
 web/fetch page      mcp__custom-tools__web_fetch_page_1a2b3c4d       web/fetch page
                                         └─ unsafe characters → "_", plus a hash
```

- **Names.** A tool whose name uses only letters, digits, `_`, and `-`, and fits within the API's 128-character limit for the full MCP name, keeps its name. Other names get a cleaned, shortened form plus an 8-character hash of the original because Claude Code otherwise rewrites unsupported characters. Every call maps back to the exact Pi name, and each tool keeps its exposed name for the whole query.
- **Arguments.** Claude receives Pi's JSON Schema definitions, including references and constraints, with fragments incompatible with JSON Schema 2020-12 omitted. Pi validates each call's arguments and returns any validation failure to Claude as the tool result. Parameter names that Claude Code commonly substitutes map to Pi's names (`file_path` to `path`, `old_string`/`new_string` to `oldText`/`newText`). `bash` uses the timeout Claude supplies, or runs until completion or cancellation when none is supplied.
- **Results.** Claude Code tags every call with its `tool_use` ID so the bridge answers each call with that exact call's result. Calls whose arguments were cut off mid-stream never execute. Failed tool results replay as trimmed text, with image-only failures replaying as `Command failed with no output` while keeping the image visible in Pi. Successful results replay with their images.
- **Mid-turn tool changes.** When an extension enables or disables tools during a tool call, the MCP tool list updates with it. The bridge waits up to 2 seconds for Claude Code to re-read the list before releasing the tool result. A disabled tool leaves the list while still answering any call Claude already issued.
- **Long-running tools.** The bridge advertises Claude Code's maximum MCP timeout and disables automatic backgrounding for Pi tools, while Pi's own tool timeouts and cancellation still apply. If Claude Code stops waiting for a call, the bridge warns that Claude will not receive its result.
- **Connector tools.** With connectors enabled, claude.ai connector tools (`mcp__claude_ai_*`) run inside Claude Code outside the `custom-tools` server. Pi omits them from its tool-call display and records each call in the Pi session as an audit entry.

### Session reuse and rebuilds

```
                          your next prompt
                                 │
                                 ▼
          does Claude Code's copy of the conversation still
          match Pi's history?   (checked with a digest)
                                 │
              ┌────── yes ───────┴─────── no ───────┐
              ▼                                     ▼
   ┌──────────────────────┐        ┌───────────────────────────────┐
   │ RESUME               │        │ REBUILD                       │
   │ send only the new    │        │ write Pi's history out as a   │
   │ messages; the prompt │        │ Claude Code transcript, then  │
   │ cache can stay warm  │        │ resume from it                │
   └──────────────────────┘        └───────────────────────────────┘
                                    e.g. after /compact or /tree, or
                                    when another model took turns
```

A rebuild copies verified matching records from Claude Code's transcript into a new session and imports the rest from Pi's history. Keeping the copied prefix unchanged allows cache reuse when the system prompt and tool definitions also match and Anthropic still caches that prefix.

A forked Pi session can copy a verified prefix of its parent's Claude transcript into a separate transcript in the child's working directory. Rebuilds retain re-encoded images when saved originals verify their content, and they retain calls that Claude Code answered itself. If Claude gives no model response on a retry after an unanswered attempt, the bridge stops automatic retries and suggests `/compact`.

Pi can send a message as several text blocks, such as a shared brief and a separate task. Those blocks stay separate in the live prompt, steering messages, and rebuilt history.

When Pi retries a failed reply to completed tool results, Claude continues from those results. One-shot requests, such as conversation summaries, use separate execution state so the main conversation stays intact.

At query startup, the provider's `cacheRetention` stream option selects no cache (`"none"`), five minutes (`"short"`), or one hour (`"long"`). Pi's compaction and branch-summary requests select `"none"`. Requests that omit the option use Claude Code's cache policy. Inherited cache-control environment variables still apply, including `DISABLE_PROMPT_CACHING` and `FORCE_PROMPT_CACHING_5M`.

Each Claude Code session is paired with the Pi session file's identity so reopening the same file can resume the conversation. A copied Pi file gets a separate Claude transcript built from its own history so the source transcript stays intact. Saved sessions whose file identity is unknown also get a separate transcript on restore. If another writer appends conversation turns after the bridge's last observed Claude reply, the next request rebuilds into a separate transcript from Pi's history.

When Pi compacts or rewrites history during a Pi tool call, the bridge restarts from Pi's new history with the completed tool results. If the active query used one of Claude Code's own connectors, that query finishes first before the next turn switches to Pi's new history.

## Install

Pi discovers the extension when this dot314 checkout is your Pi agent directory. To load it explicitly for one run from the checkout root:

```bash
pi -e ./extensions/pi-claude-bridge/bundle/index.js
```

Pi loads the committed bundle, which includes the JavaScript runtime dependencies. To develop the bridge, run `npm ci` and `npm run build` in `extensions/pi-claude-bridge`, then run `/reload` in Pi. Claude Code itself must be installed separately.

A Claude Code login is required. Make `claude` available on `PATH` or set `provider.pathToClaudeCodeExecutable` in `claude-bridge.json`. System prompt replacement is optional. [Settings](#settings) covers all configuration options.

Opus 5.6 and Sonnet 5.6 require [Claude Code 2.1.354 or later](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md#21354). In Pi, run `/model pi-claude/claude-opus-5-6` or `/model pi-claude/claude-sonnet-5-6`. If the picker shows only scoped models, press Tab to search all models.

Claude Sonnet 5.5 (`pi-claude/claude-sonnet-5-5`) requires [Claude Code 2.1.284 or later](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md#21284). Claude Opus 5.5 (`pi-claude/claude-opus-5-5`) requires [Claude Code 2.1.280 or later](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md#21280). Fable 5.2 (`pi-claude/claude-fable-5-2`) requires [Claude Code 2.1.321 or later](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md#21321), and Fable 5.1 requires [Claude Code 2.1.255 or later](https://code.claude.com/docs/en/model-config#work-with-fable). These requirements apply to an executable chosen through `provider.pathToClaudeCodeExecutable` or found on `PATH`, which takes precedence over the SDK's bundled CLI. Account access and usage-credit requirements still apply.

## Features

- Select Claude models from Pi's model menu, including Opus 5.6, Sonnet 5.6, Fable 5.2, and Fable 5.1.
- Keep your selected model after a Claude refusal so you can inspect the error and switch with `/model` before resending.
- Run Pi tool calls during Claude conversations.
- Steer Claude while a Pi tool runs.
- Resume the Claude conversation across Pi turns.
- Configure model effort and forwarded prompt context.
- Optionally use the Claude account's connectors.

## Settings

Configuration is read from `claude-bridge.json` in `~/.pi/agent` and in a trusted project's `.pi/` directory (`PI_CODING_AGENT_DIR` overrides the user directory). Run `/pi-claude` to show the provider's current status.

Run `/pi-claude models` to inspect the models in the installed Claude Code account's picker. With managed accounts, it uses the profile selected for the current session and model. The command identifies entries missing from the bridge's model list and makes no model request. Picker entries do not confirm account entitlement, so Pi's model list remains the bridge's supported list.

The `systemPrompt` settings apply only to `pi-claude-bridge`. If you also use the `anthropic-oauth-compat` extension, it reads `anthropicOAuthCompat` from `settings.json` separately.

- `enabled`: registers the `pi-claude/*` models (requires `/reload`).
- `agentNotices`: when `true`, notifies the agent once per session for each kind of bridge anomaly (an error that the bridge logged or a problem that it recovered from). The notice is attached to your next prompt and shown in the TUI. Only interactive sessions receive notices: anomalies hit by in-process subagents are forwarded to your interactive session and labeled as coming from a subagent. Defaults to `false`, and only the user `claude-bridge.json` can enable it. Detailed diagnostics are written to the bridge logs only when `CLAUDE_BRIDGE_DEBUG=1` is also set.
- `systemPrompt.replacement`: replaces Pi's default opening instructions, tool list, and documentation section (Claude receives tools as MCP definitions). By default, the prompt retains Pi's rules, tool guidelines, project context, skills, `APPEND_SYSTEM.md`, and extension-added sections such as model-specific instructions. If the session supplies its own base (`SYSTEM.md`, `--system-prompt`, an SDK `systemPrompt`, or a `pi-subagents` replace-mode prompt), Claude receives the replacement followed by the complete prompt Pi built. Compaction, branch summaries, and extensions' independent model calls keep their own prompts. When a caller supplies a copy of Pi's complete default prompt, only the default base is replaced while the caller's instructions and appended sections stay intact.
- `systemPrompt.includeModelLine`: prepends `Active model: provider/modelId` to the replacement.
- `systemPrompt.preservePiContext`: retains Pi-managed context after the replacement (defaults to `true`). Setting `false` sends only the replacement in place of Pi's main agent prompt when that prompt has Pi's default base, discarding appended instructions and extension-added sections too. A session's own base is never dropped, so under `false` it still arrives after the replacement together with its context. When no replacement is configured, the complete prompt is sent under either setting.
- `provider.fastMode`, `provider.pathToClaudeCodeExecutable`: control how the Claude Code subprocess is launched.
- `provider.allowUsageCredits`: when `true`, allows requests to draw on Claude usage credits instead of your plan's included allowance. Defaults to `false`, and only the user `claude-bridge.json` can enable it. When Claude Code reports usage credits in use while this option is off, the bridge interrupts the query and stops automatic continuation and account rotation. Anthropic may already have charged the request before detection occurs, so disable usage credits in your Claude account settings to prevent charges. Models or modes that require usage credits need this opt-in too.
- `provider.forceEffort`, `provider.modelEffortOverrides`: pin a Claude effort level for every request or per model. Override keys accept bare IDs (`claude-opus-4-8`), `pi-claude/<id>`, or `*`, and values accept `low`, `medium`, `high`, `xhigh`, or `max`. A per-model entry takes precedence over `forceEffort`.
- `provider.settingSources`: loads selected filesystem settings from Claude Code. By default, no settings load when connectors are disabled, and user settings load when connectors are enabled. Authentication through a user-settings `apiKeyHelper` requires effective sources that include `"user"`.
- `provider.inheritAnthropicEnv`: when `true` in the user `claude-bridge.json`, allows `ANTHROPIC_BASE_URL`, `ANTHROPIC_API_KEY`, and `ANTHROPIC_AUTH_TOKEN` for a gateway or API key. By default, the bridge blocks those variables in the parent environment and in Claude Code settings loaded for the request. Managed subscription profiles always block those overrides even when enabled for the default account.

Claude Code children identify their client as `pi-claude-bridge` through `CLAUDE_CODE_ENTRYPOINT`. They start with their own session environment, nonessential traffic disabled, and Claude Code's automatic memory and background consolidation turned off. This applies to conversations, account probes, and model discovery. Automatic `@file` expansion and silent-turn reminders in Claude Code are also disabled while Pi continues to process file arguments and supply its own instructions and attachments. Conversation queries disable the extra API-request records that Claude Code can write to its transcript. On Windows, `PATH` lookup selects native `.exe` files, with `provider.pathToClaudeCodeExecutable` taking precedence.

If Anthropic returns its "Third-party apps now draw from your extra usage" error, the bridge displays that error with a troubleshooting hint. Check context files and extension prompts for the combination of `custom providers (docs/custom-provider.md)` and `pi packages (docs/packages.md)`. Pi 1.5's default prompt uses different wording. Setups that manage the prompt elsewhere can leave `systemPrompt.replacement` unset.

Example `claude-bridge.json`:

```json
{
  "systemPrompt": {
    "replacement": "You are Claude Code, Anthropic's official CLI for Claude.",
    "includeModelLine": true,
    "preservePiContext": true
  }
}
```

Environment variables:

- `CLAUDE_BRIDGE_STREAM_IDLE_TIMEOUT` (default `90s`): how long Claude Code may stay silent during a turn, before or after its first output, while no Pi tool call is outstanding. Bare numbers are seconds, `ms`, `s`, and `m` suffixes are accepted, and `0` disables the timeout.
- `CLAUDE_BRIDGE_DEBUG=1`: writes the bridge log, integrity diagnostics, and per-query Claude Code CLI logs under the Pi agent directory (`CLAUDE_BRIDGE_DEBUG_PATH` and `CLAUDE_BRIDGE_DIAG_PATH` move the first two log files). The bridge log ends each request with a `timing:` JSON line showing where time was spent and why a Claude session was rebuilt. When unset, debug logging and timing measurement stay off while operational files are still written: rebuilt Claude Code session files, bridge entries in the Pi session file, and the connector inventory cache when connectors are enabled.

If you use `/tree` to branch between a tool call and its result, the output remains on the other branch. The bridge shows an informational notice and sends Claude a placeholder explaining that the result is unavailable. If a missing result cannot be traced to `/tree`, the bridge warns you to check for side effects before retrying. Rebuilding the same history repeats neither the notice nor the warning.

Integrity events are recorded in `claude-bridge-integrity` entries in the Pi session file. Each entry contains metadata such as tool names and call IDs without storing tool output. Pi also warns about interrupted tool results, tool calls that Claude Code stopped waiting for, and failed replies to mid-turn messages.

Rate-limit warnings appear once per account and Pi interface for each status and limit type until the reported reset time changes. A rejected allowance remains the cause of a later connection error or idle timeout so Pi treats it as a nonretryable quota error. Claude Code can still recover and complete the request successfully. Cancellation and the usage-credit policy take precedence.

Pi's token counts cover the latest Claude request, including cache reads and writes. If Claude makes several requests for internal tools or a deferred message within one Pi response, Pi excludes the earlier requests from both the token counts and the cost estimate. Output tokens include reasoning tokens.

Pi estimates the cost of those tokens at [Anthropic's API rates](https://platform.claude.com/docs/en/about-claude/pricing), with separate rates for five-minute and one-hour cache writes. Your Claude subscription usage and charges can differ from this estimate.

Maintainer notes and the test suites are in [DEVELOPMENT.md](DEVELOPMENT.md).

## Differences from Kendex upstream

This comparison uses [Kendex's `@vanillagreen/pi-claude-bridge` 4.0.8](https://github.com/vanillagreencom/kendex/tree/fb55afe5cd4593b69939c7a53de56ea298a9b994/pi-extensions/pi-claude-bridge) as its reference. Session resumption, restarts after mid-tool compaction, managed account routing, read-only connectors, and Opus 5.5 support are present in both.

### Prompts and configuration

- Forwards Pi's system prompt, including its project instructions, skills, and extension context, with an optional base replacement. Kendex builds on Claude Code's preset prompt and selectively appends context files, skills, and recognized extension hooks. The Claude Agent SDK may still prepend its own identity text.
- Offers `systemPrompt.replacement`, `includeModelLine`, and `preservePiContext` for Pi's main agent prompt. A replacement retains Pi's rules and project context by default, and a session's own base instructions stay intact. Compaction, branch summaries, and extensions' independent model calls keep their own prompts.
- Uses user and trusted-project `claude-bridge.json` files directly, with subprocess options under `provider`. Kendex also reads its extension-manager namespace in `settings.json` and exposes a settings panel, whereas this fork uses `/pi-claude` to show status.
- Always uses strict MCP configuration. Claude Code loads no filesystem settings by default outside connector mode and loads user settings in connector mode unless `provider.settingSources` overrides that choice.
- Removes inherited `ANTHROPIC_BASE_URL`, `ANTHROPIC_API_KEY`, and `ANTHROPIC_AUTH_TOKEN` from unmanaged Claude Code children unless the user enables `provider.inheritAnthropicEnv`. Those variables also follow that setting when checking whether the provider has credentials.
- Removes inherited Claude Code session identifiers, messaging variables, and effort from child environments. Nonessential-traffic suppression applies to Claude Code children rather than Pi's own process.
- Requires `provider.allowUsageCredits: true` in user configuration for usage credits. Unapproved use reported by Claude Code stops the query, queued continuations, and account rotation, though the request may already have incurred a charge.
- Adds troubleshooting text after an actual third-party-app rejection from Anthropic. That rejection ends the request on the current account instead of triggering rate-limit rotation across other profiles.

### Tools and streamed replies

- Matches tagged MCP calls by Claude Code's `tool_use` ID. Duplicate invocations share the original wait, and an ID belonging to another tool or an already-ended call receives an error instead of another call's result.
- Executes original tool arguments from Claude Code's API-input metadata or complete streamed JSON, including literal Unicode escapes. Claude Code's normalized arguments are kept separately for matching callbacks. If neither original source is available, a handler's validated arguments supply the call.
- Gives tools with long names or unsupported characters stable MCP aliases and maps replies back to their exact Pi names.
- Forwards Pi's JSON Schema definitions and referenced definitions, whereas Kendex converts them through Zod. Pi validates the arguments. Fragments incompatible with JSON Schema 2020-12 are omitted from the advertised schema.
- Updates tools during a running query when Pi enables, disables, or redefines them. Calls already issued retain the handler and definition they need until their results are delivered.
- Sets the maximum MCP timeout and disables Claude Code's automatic backgrounding for Pi tools. A warning identifies calls that Claude Code stopped waiting for.
- Leaves an omitted `bash` timeout unset instead of injecting a 120-second limit.
- Replaces abandoned response attempts with their retries and withdraws calls belonging to the abandoned attempt. Incomplete tool calls are excluded on completion, failure, and abort paths. Late sibling calls arrive in a new turn instead of appending to a turn Pi already consumed.
- Removes partial output that Claude Code explicitly withdraws from the saved reply, including responses delivered without streaming. Pi keeps the selected model ID and reports a different serving model as `responseModel`.
- Keeps the in-progress stream intact when producing the completed or failed message and extends the wait for tool arguments while they are still arriving instead of ending a call mid-stream.
- Keeps Claude Code's file, shell, and web built-ins disabled even when Pi provides no tools. Kendex 4.0.8 can restore those built-ins for an ordinary non-connector request whose Pi tools did not reach the child.

### Steering, cancellation, and concurrent requests

- Writes steering and other user input received alongside tool results to the running query before releasing those results so Claude's next response can use both. When live delivery is unavailable, the bridge queues the input for a continuation.
- Tracks which user messages the query has accepted, including messages interleaved with tool results. Repeated callbacks skip already-accepted messages. Ambiguous history changes trigger a rebuild from Pi's history.
- Retains completed replies when a deferred continuation fails, warns about the unanswered message, and keeps legitimate repeated text from successive replies.
- Reports a failure that arrives after Pi received a tool turn through the following tool-result callback instead of modifying the delivered turn or treating it as success.
- Continues Pi's retry of a failed reply from the completed tool results with a continuation prompt excluded from Pi's stored history. Cancellation and nonretryable failures do not authorize that continuation.
- Restarts at a Pi tool boundary when system instructions change, using the current prompt and completed results. A query with child-executed calls absent from Pi's history stops with an error instead of replaying incomplete history.
- Starts a fresh query for a prompt submitted right after Esc. Cancellation stops waiting for an unresponsive Claude Code query after a five-second grace period.
- Watches for silence throughout the response, including after the first output, while allowing for Pi tool execution and retry backoff announced by Claude Code.
- Stops repeated unanswered attempts after an idle-timeout rebuild instead of retrying indefinitely.
- Runs reviewers, summarizers, and MCP sampling requests as separate Claude queries even when they share the main conversation's Pi session ID. Explicit one-shots stay separate even when they include the main conversation's tool history, so their callbacks continue their own query and leave the main session's state intact.

### History and models

- Checks a content hash before reusing Claude's session, detecting edits that leave the message count unchanged. Tool-result bodies are excluded from that check so pruning old results does not force a rebuild.
- Copies verified native transcript prefixes for rebuilds and Pi forks, including calls that Claude Code answered itself and re-encoded images backed by verified saved originals. A fork reads its parent's transcript without changing it.
- Distinguishes copied Pi session files from their originals. Checks for native conversation turns appended after the bridge's last observed reply and rebuilds into a separate transcript when the source changed or cannot be verified.
- Rebuilds a reopened Pi session when Claude's copy was left out of date. Rebuilds omit failed or aborted assistant turns and their associated tool results.
- Imports failed tool results as text to match Claude Code's live MCP representation, while images in successful results remain available for replay.
- Preserves verified native history across tool-input normalization and bridge-generated continuation prompts. Recorded original arguments must match Pi's history, so edits end the copied prefix before the changed turn. This helps forks and rewinds reuse matching history, subject to Claude's cache lifetime and request-prefix requirements.
- Replays redacted thinking in its correct format. A trailing Claude reply with incomplete thinking becomes a note containing its text, calls, and results in order, including result images.
- Suppresses Claude Code's automatic continuation of an interrupted stored turn so Pi supplies the next prompt.
- Keeps unanswered prompts available after Esc and suppresses Claude Code's synthetic "No response requested." reply.
- Supports Opus 5.6, Sonnet 5.6, Sonnet 5.5, and Fable 5.2. Pi hides the "off" thinking level for models that require thinking.
- Provides `/pi-claude models` to inspect the selected account's Claude Code picker catalog without making a model request or filtering Pi's supported model list.
- Reports the latest underlying Claude request's usage so internal requests do not multiply Pi's context estimate. Reasoning tokens and one-hour cache writes are reported as subsets of output and cache-write totals. Because earlier internal requests within a turn are omitted, these counters measure request context only.
- Stops on a refusal and includes a `claude_refusal` diagnostic in the error so retry extensions can distinguish a refusal from a transient failure.

### Diagnostics and distribution

- Requires `agentNotices: true` in user configuration for agent notices, independently of `CLAUDE_BRIDGE_DEBUG=1`. Errors and warnings that need attention still appear in Pi by default.
- Reports a rejected subscription allowance as the cause of subsequent transport failures or idle termination so Pi avoids retrying a spent quota. Warning deduplication is scoped to the account and Pi interface, while each affected request still emits its rate-limit event.
- Rotates debug and diagnostic logs, prunes old Claude Code CLI logs, and records the versions of Node, Pi, and Claude Code when debugging is enabled. Log messages summarize payloads using counts, types, and lengths. Malformed JSON diagnostics omit the input text quoted by the parser.
- Keeps provider registration and shared module state usable across `/new`, fork, resume, and `/reload`, including when Pi loads TypeScript source directly.
- Ships as dot314's local extension with a committed provider bundle. `npm run test:ci` builds it, checks types and exported state, and runs the offline tests. The lockfile pins Claude Agent SDK `0.3.322` for reproducible builds.
- Selects native `.exe` files when looking for Claude Code on Windows `PATH` instead of extensionless shell wrappers.

### Changes developed separately in Kendex

Kendex 4.0.8 also has capabilities and optimizations that this fork has not incorporated:

- Integration with Kendex's settings editor, a service that publishes the authenticated billing identity to other extensions, and a separately exported connector-inventory module.
- Cached settings reads, memoized hashes for session restoration, cached executable-header checks, and broader lazy formatting of debug messages.
- End-of-query cleanup that releases stored tool arguments and parked results while the session is idle, plus a broader clean-start check for Pi history that converts to no Claude records.

## Connectors

Connectors are disabled by default. Enable them by setting `provider.enableConnectors` in the user `claude-bridge.json` or setting `CLAUDE_BRIDGE_ENABLE_CONNECTORS`. Project configuration cannot enable them.

Connector access is read-only by default. For a dedicated process running an approved write, set `CLAUDE_BRIDGE_CONNECTOR_WRITE=allow` and avoid storing `allow` in persistent `provider.connectorWriteMode` configuration. Use `/pi-claude:connectors` to list the account's connectors.

Before each query, the bridge verifies the cached connector list against the current login and organization. After a login change or token refresh, the first query may start before the new connector list arrives.

With connectors enabled, Claude Code loads user settings. An explicit `provider.settingSources` list in `claude-bridge.json` changes that selection. Including project or local settings lets those files affect the subprocess.

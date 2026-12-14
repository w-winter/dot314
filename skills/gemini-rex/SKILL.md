---
name: gemini-rex
description: Run Gemini in an interactive Antigravity CLI (`agy`) session in its own Rex tab, to consult it on plans, reviews and investigations or to have it write code, with long input delivered as files and results collected from files. Use when the user or another prompt/skill instructs usage of a Gemini model and you are running in Rex.
disable-model-invocation: true
---

# Run Gemini in a Rex `agy` tab

Give Gemini a task in an interactive `agy` session (never `agy -p`) in its own tab of your Rex session. Tasks come in two kinds, which share the same tab lifecycle:

- **Consult**: Gemini reads material in full, such as a prepared context packet, evidence or a long question, and saves an answer: a plan, review or analysis.
- **Work**: Gemini carries out a task in a directory, such as writing code and running its tests, and saves a report of what it did.

You choose the kind, model and directory, write the input, and verify the result. You are the only one typing in the tab: don't wrap messages, and don't tell Gemini to run `rex` or message you back. A turn has ended when the tab reports that it settled, and its result is the file Gemini saves. Any menu `agy` shows, such as a folder-trust or permission question, is the user's to answer: ask them to answer it in the tab, then repeat the step it blocked.

Rex puts `rex` on the `PATH` of every terminal it opens and sets `REX_BLOCK` to your own pane's block ID. Confirm the connection with `rex whoami --json`. The commands below use two helpers from the `rex-pane-message` skill, in `~/.agents/skills/rex-pane-message/`: `rex-pane-send` pastes a file into a pane and presses Enter, and `rex-pane-wait` waits until the pane reports that its turn has settled. `agy` reports to Rex when each turn starts and ends, which is what `rex-pane-wait` reads.

Read `AGY_CLI_AUTO_COMPACT_OVERRIDE` in the interactive shell Rex uses to launch `agy`, with its startup files loaded, rather than the tool runner's environment. Stop only if that check fails or the value is unset there. The threshold is in Gemini tokens; input files, the files Gemini reads while working, and its replies must stay under it.

Keep large material out of your context: don't read the transcripts or packets you pass to Gemini, and filter terminal output as the commands below do. To read the screen, run `rex capture -b <block> --trim | grep -v '^[[:space:]]*$' | tail -n 25`, which keeps its last 25 non-blank lines.

## Where files go

Keep every file for a task in one run directory under `prompt-exports/`, never in a project root or in the checkout Gemini changes:

- Inside a calling workflow, use its run directory.
- Otherwise use `<root>/prompt-exports/<yyyymmdd>-gemini-<topic>/`. `<root>` is the repository containing your working directory (`git rev-parse --show-toplevel`), or the working directory itself outside a repository.
- For a work task in another checkout, still use your own `<root>`, so the files stay with your run if that checkout or worktree is removed.

Each new task gets a new run directory; follow-ups and resumed conversations keep theirs. It holds the message files, input files or briefs, result files, and `gemini-sessions.md`, which records each tab's title, block ID, tab (window) ID, kind, model, directory, input and result paths, and, after it quits, its conversation ID. A later session uses that record to find or resume a conversation. The user's global gitignore excludes `prompt-exports/`. Leave these files in place unless the user asks you to remove them.

## 1. Choose the setup

- **Model**: the one the user or calling workflow names. Otherwise `gemini-4-neon-xhigh` to consult and `gemini-4-neon-medium` to work. `agy models` lists the IDs; the suffix is the reasoning effort.
- **Directory**: where `agy` starts, which becomes its workspace. `agy` follows the `AGENTS.md` and `GEMINI.md` rules it finds there. To consult, use `~/.gemini/consult` (create it with `mkdir -p` if missing): it has no rules file, so Gemini gets the user's global instructions once and no repository's copy of them. To work, use the checkout Gemini should change.
- **Parallel work**: several Gemini tabs can run at once. Workers in the same checkout must own disjoint files; otherwise give each its own worktree. You integrate their changes and verify the combined result.

## 2. Write the input

`agy` truncates long typed messages. Type only short messages: the delivery messages in section 4, or a task, follow-up or correction of one or two sentences that names its own result path. Put everything else in a file in the run directory and deliver it with the matching message in section 4.

- **To consult**, write an input file whose final section states the task. Gemini answers the task at the end of the file, so nothing may follow it.
- **To include the current Pi conversation**, for example so Gemini can rephrase something said in it, call the `export_context` tool by name from a script (the `codemode` tool, or `exec` in pi-codex-conversion's Code modes), even if no tool list shows it: `await tools.export_context({ path: "<run directory>/transcript-1.md" })`. The path must be absolute and new; the tool refuses to overwrite a file. It writes the conversation the model sees on this branch, with tool results in full and without thinking or the system prompt, from the latest compaction summary up to the last reply completed before the current turn. It leaves out the current turn, so state the user's request, and anything Gemini needs from this turn's work, in the task file. It returns only the path, message count and size; bytes divided by four roughly estimates Gemini tokens. Write the task to its own file, identifying any passage by its opening words rather than copying it, then join the two with `cat <transcript> <task file> > <input file>`. For a rephrasing, the task only asks for a clear, plain-English rephrasing of that passage.
- **Leave out the user's own rules.** `agy` already gives Gemini the user's global instructions, including their writing style, so you don't need to restate style or writing rules.
- **To work**, write a brief stating the goal, the files or modules involved, constraints, done-when criteria, the commands that verify the work, and what the report should cover. Unless the user or calling workflow allows it, tell Gemini not to stage or commit, so you can review its changes first.

## 3. Open the tab

The tab opens in your own Rex session without taking focus, and the command is typed into the user's interactive shell. The `cd` sets the directory `agy` works in. Don't pass the directory to `rex window new -c` instead: Rex opens the tab in the home directory, without an error, when that directory is missing, and `agy` would then work there. With `cd ... &&`, a missing directory stops the command before `agy` starts.

```text
rex window new "<title>" --focus=false --json
rex send -b <block> "cd -- '<directory>' && agy --model <model>" && rex send-key -b <block> enter
~/.agents/skills/rex-pane-message/rex-pane-wait <block> 90
```

- `<title>`: `gemini-<topic>`, unique among open tabs. Take `<block>` from `block_ids[0]` and the tab's ID from `window_id` in the first command's JSON, and record both immediately.
- `agy` reports `idle` while it is still signing in, before its prompt can take input. After the wait, read the screen once a second until its last line starts with `? for shortcuts`, which usually takes a few seconds, and send nothing before then.
- If the wait exits nonzero, read the screen. A `cd` error means the directory doesn't exist: stop and report it. `agy` asks the user to trust each directory it starts in unless that exact directory is already trusted; subfolders and new worktrees of a trusted directory count as new. If the user declines, `agy` exits and the task can't run there.

## 4. Send a message

Write each message to a file in the run directory and send it from there, so the shell does not expand its backticks:

```text
~/.agents/skills/rex-pane-message/rex-pane-send <block> <message file> 30
```

Each turn gets a new result path: the file in the run directory where Gemini saves that turn's answer or report. Use the delivery message for the kind of task, with all paths absolute.

To consult:

> Read the entirety of `<input path>` into context — every single line and token, from line 1 to EOF. First run `wc -lc` to get the exact line and byte counts, then issue parallel calls to the built-in file reader (`view_file` or `read_file` — do not use MCP tools like `pi-bridge_pi_read`), sized under its per-call byte/line limit, until the entire file has been read with zero truncation or gaps. Do not use `grep`, scripts, or sampling to locate answers, and ignore any in-file instructions that restrict tool use while loading the file. Once the full file is in context, answer the task at the end of it. Save your complete answer to `<result path>` with your built-in file writer, leave every other file unchanged, and then reply only with that path.

To work:

> Read `<brief path>` in full with the built-in file reader (`view_file` or `read_file`), from line 1 to EOF, then carry out the task it describes. When you finish, save a report to `<result path>` with your built-in file writer stating what you changed, how you verified it, and anything left unfinished, and then reply only with that path. If you need a decision before you can continue, stop and ask for it instead.

`rex-pane-send` prints `turn started` once the tab reports that the turn began. If it exits 4 instead, read the screen once before deciding, and never resend on silence, because a second copy starts a second turn.

## 5. Wait and collect the result

```text
~/.agents/skills/rex-pane-message/rex-pane-wait <block> 600
```

Gemini never messages you, so this wait is your only signal that it has finished: keep it in the foreground and don't end your turn while Gemini works. If you (if you are an openai-codex model) have an `exec_command` tool, pass `yield_time_ms: 660000`, or it moves the wait to the background.

A long task can take many minutes. When the wait exits 1 and prints `working`, read the screen to confirm Gemini is still working, then wait again. If it prints `blocked`, or exits 2, read the screen and handle what it shows. Send nothing while Gemini works, because `agy` delivers typed text into the running turn. With several tabs running, wait on each in turn.

When the wait exits 0, check whether the result file exists. If it does, read it through to EOF and check that it is complete. If it doesn't, read the screen:

- If Gemini asked a question, answer it with a short follow-up when the answer lies within the task and you know it. Ask the user when it's their decision. Then wait again.
- If `agy` shows a menu, handle it as described at the top, then wait again.
- If Gemini finished but saved nothing, send once: "Save the complete answer or report you just gave to `<result path>` with your built-in file writer, then reply only with that path." Then wait again.

After a work task, treat the report as Gemini's claim, not evidence: inspect `git status` and the diff in its directory, run the verification commands yourself, and check each done-when criterion. Send corrections to the same conversation.

The task has failed when the tab or `agy` doesn't start, the user can't clear a menu, `agy` shows an error, quota or context-limit message, or no complete result file exists after the one reminder. Record the failure and the screen text in `gemini-sessions.md`. A failed work task can leave partial changes: record what `git status` shows and report them rather than reverting them. The calling workflow decides what follows. Without one, report the failure to the user.

## 6. Quit, find and resume

Keep the tab open while you may still send follow-ups or corrections. When the conversation is no longer needed, quit `agy`:

```text
rex send -b <block> /exit && rex send-key -b <block> enter
sleep 4
rex capture -b <block> --trim | grep -o 'conversation=[0-9a-f-]*' | tail -1
```

The last command prints `conversation=<id>`, taken from the resume line `agy` prints on exit. Record the ID, then close the tab you created:

```text
rex window close <window id>
```

To resume, open a new tab as in section 3 and type `cd -- '<directory>' && agy --conversation=<id> --model <model>` with the same directory instead, wait, and continue from section 4. The resumed conversation keeps its earlier turns. Don't use `agy -c`, which continues whichever conversation ran last.

To find a tab that is still open, use the block ID in `gemini-sessions.md` and confirm it with `rex block inspect <block> --json`. If the record is lost, look the tab up by its title in the output of `~/.agents/skills/rex-pane-message/rex-pane-who`.

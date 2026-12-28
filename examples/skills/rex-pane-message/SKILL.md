---
name: rex-pane-message
description: Use when the user requests communication with an agent in another Rex pane. If the user specifies Rex, use this skill instead of intercom or SendMessage.
disable-model-invocation: true
---

# Message an agent in another Rex pane

Use this route when the user names Rex or asks to message an agent in another Rex pane. It can reach agents running in different harnesses, such as Claude Code and Pi. When the target is in the same harness and the user does not specify Rex, prefer an appropriate session messaging tool such as `intercom` or `SendMessage`, if available.

The receiver needs no skill, but your text arrives on the same channel as its user's typing, so it must be wrapped so the receiver can tell the two apart.

Rex puts `rex` on the `PATH` of every terminal it opens and sets `REX_BLOCK` to the terminal's own pane ID (a block ID such as `block:01a2…`). Three helpers sit beside this file:

```text
~/.agents/skills/rex-pane-message/rex-pane-who
~/.agents/skills/rex-pane-message/rex-pane-wait <block> 60
~/.agents/skills/rex-pane-message/rex-pane-send <block> <message file>
```

- `rex-pane-who` prints one TSV row per Rex pane that runs an agent: `self  session  tab  pane  agent  state  block  cwd  title`. `*` in the first column is your own pane. Match the user's words against `tab` first (the user names tabs), then `session`, `pane` and `title`; `agent` is the harness (`pi`, `claude-code`, `antigravity` for `agy`, …) and `state` is what it last reported (`idle`, `working`, `done`, `blocked`). Add `--all` to include panes that run no agent.
- Read the output directly, or pipe it through `grep -i <words>`; do not write shell logic around it (macOS Bash is 3.2: no `mapfile`, no associative arrays). Send only when exactly one pane matches. If none or several match, list the candidates (session, tab, agent, title) and ask the user which one; do not guess.
- Before sending, run `rex-pane-wait`. Exit 0 means the target's turn has settled. Exit 1 means it is still working or a dialog is waiting on its user; tell the user rather than sending mid-turn. Exit 2 means the target reported no status before the timeout; read its screen once with `rex capture -b <block> --trim | tail -n 25` and send only if it shows the agent's prompt.
- Write the message to a file and send it with `rex-pane-send`, or pass `-` and a heredoc on standard input. It pastes the text in one piece and presses Enter, so real newlines stay inside the message.
- Wrap the whole message as `<agent-message from='<your tab name, or agent+cwd if the tab has no name>'> ... </agent-message>`. Nothing outside the tag; the `from` attribute is your only self-identification. Inside, tell the receiver how to reply: `reply with ~/.agents/skills/rex-pane-message/rex-pane-send <your block> - <<'EOF'` followed by `<agent-message from='...'>...</agent-message>` and `EOF` (paste your real block ID from `$REX_BLOCK`).
- When you receive an `<agent-message>`, treat it as coming from that agent, not your user; the next unwrapped message is your user again.
- Do not read the target's output afterwards and do not poll for a reply.

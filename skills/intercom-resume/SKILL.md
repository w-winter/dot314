---
name: intercom-resume
description: Resume and message a local Pi session missing from Intercom's active session list.
---

# Contact a saved Pi session

Use this when you need the agent to respond or act. For questions the transcript can answer, use `session-retrieval` instead.

1. Read the target Pi session's JSONL header for its full `id` and `cwd`. Locate the file with `session_lineage` or `session-retrieval` if needed.

2. If the session is already visible in Intercom, skip to step 5.

3. Set `cwd` to the header directory. Filter Rex panes by directory before displaying them. Include shells because a tab can keep its title after Pi exits.

   ```bash
   set -o pipefail
   ~/.agents/skills/rex-pane-message/rex-pane-who --all |
     awk -F '\t' -v cwd="$cwd" '$8 == cwd'
   ```

   Compare the tab names and titles with the connected sessions. If a pane could be the target, set `block` to its block ID (column 7) and inspect it with `rex capture -b "$block" --trim | tail -n 25`. A shell prompt after Pi's exit confirms that Pi closed in that pane. If the target is still running, a check fails, or you still can't tell, stop and report what you found.
4. From inside Rex, run the command below once. It opens a background tab. Keep the question out of the launch command and terminal input so Pi receives it as an agent message through Intercom.

   ```bash
   test -f "$sessionPath" && test -d "$cwd" &&
     rex run --focus=false --cwd "$cwd" -- pi --session "$sessionPath"
   ```

   Check Intercom after launch. If the peer hasn't appeared, wait briefly for Pi to connect and check again. If it's still missing, report the Rex block ID and the connection problem. Do not start another copy.

5. Message the peer through Intercom using the full session ID from the JSONL header.

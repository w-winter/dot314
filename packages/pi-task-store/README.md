# task-store for Pi (`pi-task-store`)

A local SQLite task store for Pi that links active and deferred work to the session messages, files, and external references behind it. Tasks are stored in one database inside Pi's agent directory, browsable across projects through `/tasks` or a local web UI (`/tasks web`), and accessible to agents through the `tasks` tool with project-scoped search and per-session prompt pinning.

## Install

Requires Pi 1.0 or later and Node.js 22.19 or later.

From npm:

```bash
pi install npm:pi-task-store
```

From the [dot314](https://github.com/w-winter/dot314) Git bundle (filtered install), add this entry to `~/.pi/agent/settings.json` (or replace an existing unfiltered `git:github.com/w-winter/dot314` entry), then run `/reload` or restart Pi:

```json
{
  "packages": [
    {
      "source": "git:github.com/w-winter/dot314",
      "extensions": ["extensions/task-store/index.ts"],
      "skills": [],
      "themes": [],
      "prompts": []
    }
  ]
}
```

## Usage

```text
/tasks                            browse open and recently closed tasks
/tasks find AUTH-128              browse with an initial search
/tasks add Compare cache reads    save a task
/tasks web                        start and open the local web editor
/tasks web stop                   stop the local web editor
/tasks export ~/tasks.json        export all tasks to a new file
```

With `/tasks add`, the first line becomes the title and any remaining lines become the Markdown body. Agents can also create tasks through the `tasks` tool. Each task gets a short ID (such as `T42`) and records its working directory, resolved project root, originating Pi session, and the session entry where it was saved.

By default, `/tasks` and `/tasks web` browse across all projects. Open tasks come first, then, below a divider, the 10 closed (`done` or `dropped`) tasks updated most recently, so a task an agent closed stays visible and easy to reopen. A search or filter lists every matching closed task. In the terminal list, typing filters tasks, Tab cycles views (`open + recent closed`, `open`, `closed`, `all`), and Enter opens the selected task. From the item view, **Work on this** pins an open task to the current session and puts a starter prompt into Pi's editor without sending it. **Draft a request to refine it** puts a refinement prompt into the editor without pinning. You can also pin or unpin the current session, edit title and body, mark done, drop, or reopen.

### Search

Search covers the ID, title, body, tags, and linked sources. Words match by prefix, while hyphens, punctuation, and operators such as `AUTH-128` or `OR` match as plain text rather than query syntax. The terminal list and web editor support the same filters:

| Filter | Shows |
|---|---|
| `status:all` | Every status. Also accepts `open`, `done`, `dropped`, or `closed` (`done` and `dropped`) |
| `tag:auth` | Tasks with that tag. Quote tags with spaces |
| `project:my-app` | Tasks whose project root or working directory contains the text. Quote text with spaces |
| `session:a1b2c3d4` | Tasks created in, pinned to, or citing a session, by the start of its ID |

### Sources

A task can link to a Pi session (or a specific message in it), a file, or an external reference such as a ticket, pull request, or URL. Each link accepts an optional note describing what it establishes. Opening a task checks that linked files exist and that session files still hold the recorded session, then lists any problems. If a source moves, update the link, or add a new link if the moved file is the task's immutable originating session. Links and tags can be added or edited in the web editor or through the `tasks` tool.

## Agent tool (`tasks`)

Agents manage tasks through the `tasks` tool:

| Action | Input | Result |
|---|---|---|
| `create` | `title`, optional `body`, `tags`, `refs`, `pin` | ID, revision, and `pinned` (`false` by default) |
| `find` | optional `query`, `status`, `tag`, `project`, `allProjects`, `cursor` | Matches, 20 per page, with `nextCursor` when more remain |
| `get` | `id`, optional `offset` | The task, any source problems, and `nextOffset` when the body exceeds 12,000 characters |
| `update` | `id`, `expectedRevision`, and any of `title`, `body`, `tags`, `refs`, `status` | The new revision, or a conflict |
| `pin` | `id` | Pins an open task to the current session without changing `revision` |
| `unpin` | `id` | Removes the current session's pin without changing `revision` |

### Project scoping and pinning

`tasks find` defaults to the current project plus any tasks pinned to the calling session. Inside a Git repository (at the root, in a subfolder, or in a linked worktree), the project scope is that repository's shared common root, so sessions never climb above `.git` into a parent directory. Outside a Git repository, the scope is the current working directory and its subdirectories recursively. Pass `allProjects: true` or a `project` substring to search wider, or call `tasks get` with any task ID directly.

Pinning attaches a task to a session so its ID and title appear in that session's system prompt across compactions. Only open tasks pinned to the current session enter the prompt, while unpinned, done, and dropped tasks stay out of prompts. Forks and handovers do not inherit pins automatically. Each session pins and unpins only itself, and pins live separately from content revisions, so pinning never conflicts with concurrent edits to a task's body or fields.

Direct calls return readable text. Scripts in Pi's `codemode`, and in [Pi Codex Conversion](https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/main/pi/extensions/codex-conversion) cells and notebooks, receive structured objects:

```javascript
const { id } = await tools.tasks({
    action: "create",
    title: "Compare prompt-cache reads",
    body: "Measure normal usage before proposing an optimization.",
    refs: [{ kind: "session", entryId: "ba5eba11", note: "User asked for optimization later" }],
    pin: true,
});
const { task, sourceProblems } = await tools.tasks({ action: "get", id });
const saved = await tools.tasks({ action: "update", id, expectedRevision: task.revision, tags: ["cache"] });
text(saved.outcome); // "updated" or "conflict"
```

A session link without a `sessionId` defaults to the current session. A link into the current session also records the current entry as `atEntryId` unless you supply one, so the cited message stays readable after you switch branches. Relative file paths resolve against the current working directory. On `update`, supplying `body`, `tags`, or `refs` replaces the stored value rather than appending.

## Conflicts

Every content write (`title`, `body`, `tags`, `refs`, `status`) checks the task's current revision and increments it on success. After a conflict, the terminal and web editors preserve your draft and display the newer saved version so you can reconcile them. In the web editor, **Continue with my draft** keeps the fields you changed and takes the newer saved values for the rest. An agent receives the current revision number and must read the task again before retrying.

## Web editor

`/tasks web` starts a loopback HTTP server on `127.0.0.1` with a random port and bearer token, then opens the default browser. Use `/tasks web orca` for an [Orca](https://github.com/stablyai/orca) tab, or `/tasks web glimpse` for a macOS window if [Glimpse](https://github.com/hazat/glimpse) is installed via `npm install -g glimpseui`. The server closes when you run `/tasks web stop`, reload, switch sessions, or quit.

Selecting a task opens it for reading, with the rendered body, one line per source, and its pin status. A message in the task's own session shows just its entry ID. Hover over a source to see its full path or session file. **Edit** opens the title, status, tags, body, and sources for editing. **Save** returns to reading, and **Cancel** asks before discarding unsaved changes. **Origin and pins** lists the sessions the task is pinned to and where it was saved.

New tasks record the session that started the editor, which is also the target of **Pin to this Pi session** and **Unpin from this Pi session**. `/` focuses search and Cmd+S or Ctrl+S saves. Rendered Markdown shows raw HTML as text, leaves images unloaded, and makes only `http` and `https` links clickable.

## Storage

The extension stores tasks in `tasks.sqlite` inside Pi's agent directory (`~/.pi/agent` unless `PI_CODING_AGENT_DIR` is set), with `0600` permissions on the database and its SQLite WAL sidecars. If that directory is tracked in Git, add these entries to `.gitignore`:

```text
tasks.sqlite
tasks.sqlite-shm
tasks.sqlite-wal
```

For backups, `/tasks export <path>` writes all tasks (including closed ones), their sources, and their pins to a new JSON file with `0600` permissions and refuses to overwrite existing files. **Export all** in the web editor downloads the same JSON snapshot as `tasks.json` using the browser's download folder and default file permissions. Copying `tasks.sqlite` directly while Pi is running can miss uncheckpointed WAL writes.

Removing the extension (`pi remove npm:pi-task-store` for npm installs, or removing the entry from `settings.json` for a Git bundle install) leaves the database and exports intact. To delete all stored tasks, quit Pi and remove `tasks.sqlite` along with any `tasks.sqlite-shm` or `tasks.sqlite-wal` files beside it.

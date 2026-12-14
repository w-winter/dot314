"""SQLite WAL + FTS5 storage, incremental sync, and context lookup for session traces"""

from __future__ import annotations

import os
import re
import sqlite3
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from .parsers import ParsedSession, parse_session_file, should_skip_file

DEFAULT_DB_PATH = Path.home() / ".cache" / "session-index" / "sessions.sqlite"
SYNC_BATCH_SIZE = 200
SCHEMA_VERSION = "1"
SKILL_BLOCK_RE = re.compile(r'<skill\s+[^>]*name="([^"]+)"[^>]*>.*?</skill>', re.DOTALL)
FILE_BLOCK_RE = re.compile(r'<file\s+[^>]*name="([^"]+)"[^>]*>.*?</file>', re.DOTALL)
CAVEAT_BLOCK_RE = re.compile(r"<local-command-caveat>.*?</local-command-caveat>", re.DOTALL)

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
    session_key TEXT PRIMARY KEY,
    source_path TEXT UNIQUE NOT NULL,
    session_id TEXT NOT NULL,
    agent TEXT NOT NULL,
    project TEXT,
    cwd TEXT,
    parent_session TEXT,
    git_branch TEXT,
    git_commit TEXT,
    started_at TEXT,
    ended_at TEXT,
    mtime_ns INTEGER NOT NULL,
    size_bytes INTEGER NOT NULL,
    message_count INTEGER NOT NULL,
    user_message_count INTEGER NOT NULL,
    tool_call_count INTEGER NOT NULL,
    tool_error_count INTEGER NOT NULL,
    compaction_count INTEGER NOT NULL,
    branch_summary_count INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_key TEXT NOT NULL REFERENCES sessions(session_key),
    seq INTEGER NOT NULL,
    line_no INTEGER NOT NULL,
    entry_id TEXT,
    parent_id TEXT,
    role TEXT NOT NULL,
    timestamp TEXT,
    provider TEXT,
    model TEXT,
    stop_reason TEXT,
    input_tokens INTEGER,
    output_tokens INTEGER,
    cache_read_tokens INTEGER,
    cache_write_tokens INTEGER,
    cost_usd REAL,
    text TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
    text,
    content='messages',
    content_rowid='id',
    tokenize='porter unicode61'
);

CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
    INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text);
END;

CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.id, old.text);
END;

CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE ON messages BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.id, old.text);
    INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text);
END;

CREATE TABLE IF NOT EXISTS tool_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_key TEXT NOT NULL REFERENCES sessions(session_key),
    seq INTEGER NOT NULL,
    line_no INTEGER NOT NULL,
    message_entry_id TEXT,
    tool_call_id TEXT,
    tool_name TEXT NOT NULL,
    target TEXT,
    is_error INTEGER NOT NULL DEFAULT 0,
    result_bytes INTEGER,
    error_excerpt TEXT,
    timestamp TEXT
);

CREATE INDEX IF NOT EXISTS idx_sessions_agent_started ON sessions(agent, started_at);
CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project);
CREATE INDEX IF NOT EXISTS idx_sessions_session_id ON sessions(session_id);
CREATE INDEX IF NOT EXISTS idx_messages_session_seq ON messages(session_key, seq);
CREATE INDEX IF NOT EXISTS idx_messages_role ON messages(role);
CREATE INDEX IF NOT EXISTS idx_tool_calls_session ON tool_calls(session_key, seq);
CREATE INDEX IF NOT EXISTS idx_tool_calls_name_error ON tool_calls(tool_name, is_error);
"""


@dataclass
class SyncSummary:
    """Counts and timing returned by an incremental sync run"""

    db_path: str
    indexed: int
    unchanged: int
    removed: int
    skipped: int
    failed: int
    elapsed_s: float
    db_size_bytes: int

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def default_roots() -> dict[str, Path]:
    """Resolve default session directories for Pi, Claude, Codex, and Antigravity"""
    home = Path.home()
    pi_env = os.environ.get("PI_CODING_AGENT_SESSION_DIR")
    pi_root = Path(os.path.expanduser(pi_env)) if pi_env else home / ".pi" / "agent" / "sessions"
    return {
        "pi": pi_root,
        "claude": home / ".claude" / "projects",
        "codex": home / ".codex" / "sessions",
        "agy": home / ".gemini" / "antigravity-cli" / "brain",
    }


def open_db(db_path: Path, *, read_only: bool = False) -> sqlite3.Connection:
    """Open the SQLite session index with WAL mode and busy timeout"""
    if read_only:
        con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=10.0)
        con.row_factory = sqlite3.Row
        con.execute("PRAGMA busy_timeout = 10000")
        return con

    db_path.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(db_path, timeout=10.0)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA busy_timeout = 10000")
    con.execute("PRAGMA journal_mode = WAL")
    con.execute("PRAGMA synchronous = NORMAL")
    con.execute("PRAGMA foreign_keys = ON")
    con.executescript(SCHEMA_SQL)
    con.execute(
        "INSERT OR REPLACE INTO meta(key, value) VALUES ('schema_version', ?)",
        (SCHEMA_VERSION,),
    )
    con.commit()
    return con


def _delete_session(con: sqlite3.Connection, session_key: str) -> None:
    """Delete child rows explicitly so AFTER DELETE triggers keep messages_fts synchronized"""
    con.execute("DELETE FROM messages WHERE session_key = ?", (session_key,))
    con.execute("DELETE FROM tool_calls WHERE session_key = ?", (session_key,))
    con.execute("DELETE FROM sessions WHERE session_key = ?", (session_key,))


def _insert_session(con: sqlite3.Connection, parsed: ParsedSession) -> None:
    user_count = sum(1 for msg in parsed.messages if msg.role == "user")
    error_count = sum(1 for tc in parsed.tool_calls if tc.is_error)

    con.execute(
        """
        INSERT INTO sessions (
            session_key, source_path, session_id, agent, project, cwd,
            parent_session, git_branch, git_commit, started_at, ended_at,
            mtime_ns, size_bytes, message_count, user_message_count,
            tool_call_count, tool_error_count, compaction_count, branch_summary_count
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            parsed.session_key,
            parsed.source_path,
            parsed.session_id,
            parsed.agent,
            parsed.project,
            parsed.cwd,
            parsed.parent_session,
            parsed.git_branch,
            parsed.git_commit,
            parsed.started_at,
            parsed.ended_at,
            parsed.mtime_ns,
            parsed.size_bytes,
            len(parsed.messages),
            user_count,
            len(parsed.tool_calls),
            error_count,
            parsed.compaction_count,
            parsed.branch_summary_count,
        ),
    )

    if parsed.messages:
        con.executemany(
            """
            INSERT INTO messages (
                session_key, seq, line_no, entry_id, parent_id, role,
                timestamp, provider, model, stop_reason, input_tokens,
                output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, text
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    parsed.session_key,
                    msg.seq,
                    msg.line_no,
                    msg.entry_id,
                    msg.parent_id,
                    msg.role,
                    msg.timestamp,
                    msg.provider,
                    msg.model,
                    msg.stop_reason,
                    msg.input_tokens,
                    msg.output_tokens,
                    msg.cache_read_tokens,
                    msg.cache_write_tokens,
                    msg.cost_usd,
                    msg.text,
                )
                for msg in parsed.messages
            ],
        )

    if parsed.tool_calls:
        con.executemany(
            """
            INSERT INTO tool_calls (
                session_key, seq, line_no, message_entry_id, tool_call_id,
                tool_name, target, is_error, result_bytes, error_excerpt, timestamp
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    parsed.session_key,
                    tc.seq,
                    tc.line_no,
                    tc.message_entry_id,
                    tc.tool_call_id,
                    tc.tool_name,
                    tc.target,
                    1 if tc.is_error else 0,
                    tc.result_bytes,
                    tc.error_excerpt,
                    tc.timestamp,
                )
                for tc in parsed.tool_calls
            ],
        )


def _discover_agent_files(agent: str, root: Path) -> tuple[list[tuple[str, Path, str, int, int]], int]:
    resolved_root = root.expanduser().resolve()
    if not resolved_root.is_dir():
        return [], 0

    found: list[tuple[str, Path, str, int, int]] = []
    skipped = 0
    for dirpath, dirnames, filenames in os.walk(resolved_root, followlinks=True):
        dirnames[:] = [d for d in dirnames if not d.startswith(".") or d == ".system_generated"]
        for filename in filenames:
            if not filename.endswith(".jsonl"):
                continue
            abs_path = Path(dirpath) / filename
            rel_posix = abs_path.relative_to(resolved_root).as_posix()
            if should_skip_file(agent, rel_posix):
                skipped += 1
                continue
            try:
                st = abs_path.stat()
            except OSError:
                continue
            found.append((agent, abs_path, f"{agent}/{rel_posix}", st.st_mtime_ns, st.st_size))
    return found, skipped


def _discover_files(roots: dict[str, Path]) -> tuple[list[tuple[str, Path, str, int, int]], int]:
    """Walk configured roots and return (agent, abs_path, session_key, mtime_ns, size_bytes)"""
    discovered: list[tuple[str, Path, str, int, int]] = []
    skipped = 0
    for agent, root in sorted(roots.items()):
        agent_files, agent_skipped = _discover_agent_files(agent, root)
        discovered.extend(agent_files)
        skipped += agent_skipped
    return discovered, skipped


def _partition_changes(
    discovered: list[tuple[str, Path, str, int, int]],
    existing: dict[str, tuple[int, int, str]],
    *,
    force: bool,
) -> tuple[list[tuple[str, Path, str, int, int]], set[str], int]:
    seen_keys: set[str] = set()
    to_ingest: list[tuple[str, Path, str, int, int]] = []
    unchanged = 0

    for item in discovered:
        _, _, session_key, mtime_ns, size_bytes = item
        seen_keys.add(session_key)
        prev = existing.get(session_key)
        if not force and prev is not None and prev[0] == mtime_ns and prev[1] == size_bytes:
            unchanged += 1
            continue
        to_ingest.append(item)

    return to_ingest, seen_keys, unchanged


def _upsert_session_in_tx(con: sqlite3.Connection, parsed: ParsedSession, *, force: bool) -> bool:
    """Upsert one session inside an active write transaction, skipping concurrent duplicates"""
    rows = con.execute(
        "SELECT session_key, mtime_ns, size_bytes FROM sessions WHERE session_key = ? OR source_path = ?",
        (parsed.session_key, parsed.source_path),
    ).fetchall()
    if (
        not force
        and len(rows) == 1
        and rows[0]["session_key"] == parsed.session_key
        and rows[0]["mtime_ns"] == parsed.mtime_ns
        and rows[0]["size_bytes"] == parsed.size_bytes
    ):
        return False
    for row in rows:
        _delete_session(con, str(row["session_key"]))
    _insert_session(con, parsed)
    return True


def _ingest_batch(
    con: sqlite3.Connection,
    batch: list[tuple[str, Path, str, int, int]],
    *,
    force: bool = False,
) -> tuple[int, int]:
    parsed_batch: list[ParsedSession] = []
    failed = 0
    for agent, abs_path, session_key, mtime_ns, size_bytes in batch:
        try:
            parsed_batch.append(parse_session_file(agent, abs_path, session_key, mtime_ns, size_bytes))
        except OSError:
            failed += 1

    if not parsed_batch:
        return 0, failed

    written = 0
    con.execute("BEGIN IMMEDIATE")
    for parsed in parsed_batch:
        if _upsert_session_in_tx(con, parsed, force=force):
            written += 1
    con.commit()
    return written, failed


def sync_corpus(
    db_path: Path,
    roots: dict[str, Path],
    *,
    force: bool = False,
) -> SyncSummary:
    """
    Incrementally sync session JSONL files from configured roots into SQLite

    Args:
        db_path (Path): SQLite database file path
        roots (dict[str, Path]): Mapping of agent name to root directory
        force (bool): Re-parse all files even when mtime and size match

    Returns:
        SyncSummary with indexing counts, elapsed seconds, and DB size
    """
    start = time.perf_counter()
    discovered, skipped = _discover_files(roots)
    scanned_agents = {agent for agent, root in roots.items() if root.expanduser().is_dir()}

    indexed = 0
    removed = 0
    failed = 0

    with open_db(db_path) as con:
        existing: dict[str, tuple[int, int, str]] = {
            row["session_key"]: (row["mtime_ns"], row["size_bytes"], row["agent"])
            for row in con.execute("SELECT session_key, mtime_ns, size_bytes, agent FROM sessions")
        }
        to_ingest, seen_keys, unchanged = _partition_changes(discovered, existing, force=force)
        stale_keys = [
            key
            for key, (_, _, agent) in existing.items()
            if agent in scanned_agents and key not in seen_keys
        ]

        if stale_keys:
            con.execute("BEGIN IMMEDIATE")
            for key in stale_keys:
                _delete_session(con, key)
            con.commit()
            removed = len(stale_keys)

        for offset in range(0, len(to_ingest), SYNC_BATCH_SIZE):
            batch_indexed, batch_failed = _ingest_batch(con, to_ingest[offset : offset + SYNC_BATCH_SIZE], force=force)
            indexed += batch_indexed
            failed += batch_failed

    elapsed_s = round(time.perf_counter() - start, 3)
    db_size = db_path.stat().st_size if db_path.exists() else 0
    return SyncSummary(
        db_path=str(db_path),
        indexed=indexed,
        unchanged=unchanged,
        removed=removed,
        skipped=skipped,
        failed=failed,
        elapsed_s=elapsed_s,
        db_size_bytes=db_size,
    )


def resolve_session(con: sqlite3.Connection, target: str) -> sqlite3.Row:
    """Resolve a session by unique session_key/source_path, unique session_id, or unique prefix"""
    direct = con.execute(
        "SELECT * FROM sessions WHERE session_key = ? OR source_path = ? LIMIT 1",
        (target, target),
    ).fetchone()
    if direct is not None:
        return direct

    by_id = con.execute(
        "SELECT * FROM sessions WHERE session_id = ? ORDER BY ended_at DESC LIMIT 10",
        (target,),
    ).fetchall()
    if len(by_id) == 1:
        return by_id[0]
    if len(by_id) > 1:
        keys = ", ".join(row["session_key"] for row in by_id)
        raise ValueError(f"Ambiguous session_id {target!r}; use session_key or source_path. Matches: {keys}")

    prefix_matches = con.execute(
        """
        SELECT * FROM sessions
        WHERE session_id LIKE ? OR session_key LIKE ?
        ORDER BY ended_at DESC
        LIMIT 5
        """,
        (f"{target}%", f"%{target}%"),
    ).fetchall()
    if len(prefix_matches) == 1:
        return prefix_matches[0]
    if not prefix_matches:
        raise ValueError(f"No session matching {target!r}")
    keys = ", ".join(row["session_key"] for row in prefix_matches)
    raise ValueError(f"Ambiguous session reference {target!r}; matches: {keys}")


def _filter_context_rows(
    rows: list[sqlite3.Row],
    *,
    roles: tuple[str, ...],
    include_empty: bool,
) -> list[sqlite3.Row]:
    filtered = rows
    if roles:
        role_set = set(roles)
        filtered = [row for row in filtered if str(row["role"]) in role_set]
    if not include_empty:
        filtered = [row for row in filtered if bool(row["text"])]
    return filtered


def _query_flat_context(
    con: sqlite3.Connection,
    session_key: str,
    *,
    seq: int | None,
    window: int,
    limit: int | None,
    roles: tuple[str, ...],
    include_empty: bool,
) -> list[sqlite3.Row]:
    clauses = ["session_key = ?"]
    params: list[Any] = [session_key]
    if seq is not None:
        clauses.append("seq BETWEEN ? AND ?")
        params.extend([max(0, seq - window), seq + window])
    if roles:
        placeholders = ", ".join("?" for _ in roles)
        clauses.append(f"role IN ({placeholders})")
        params.extend(roles)
    if not include_empty:
        clauses.append("text != ''")

    where_sql = " AND ".join(clauses)
    effective_limit = limit if limit is not None else (20 if seq is None else None)
    limit_sql = " LIMIT ?" if effective_limit is not None else ""
    if effective_limit is not None:
        params.append(max(1, effective_limit))

    return con.execute(
        f"""
        SELECT seq, line_no, entry_id, parent_id, role, timestamp, model, text
        FROM messages
        WHERE {where_sql}
        ORDER BY seq ASC{limit_sql}
        """,
        params,
    ).fetchall()


def _collapse_wrappers(text: str) -> str:
    """Collapse injected <skill>, <file>, and <local-command-caveat> XML blocks for concise skimming"""
    cleaned = CAVEAT_BLOCK_RE.sub("", text)
    cleaned = SKILL_BLOCK_RE.sub(lambda m: f"[skill: {m.group(1)}]", cleaned)
    cleaned = FILE_BLOCK_RE.sub(lambda m: f"[file: {Path(m.group(1)).name or m.group(1)}]", cleaned)
    return cleaned.strip()


def _truncate_message_text(text: str, max_chars: int) -> str:
    if not text:
        return ""
    collapsed = _collapse_wrappers(text)
    if len(collapsed) <= max_chars:
        return collapsed
    overflow = len(collapsed) - max_chars
    return f"{collapsed[:max_chars]}... (+{overflow} chars)"


def get_session_context(
    db_path: Path,
    target: str,
    *,
    seq: int | None = None,
    window: int = 5,
    limit: int | None = None,
    branch: bool = False,
    roles: tuple[str, ...] = (),
    include_empty: bool = False,
    max_chars: int | None = None,
) -> dict[str, Any]:
    """
    Fetch surrounding messages for a session, optionally following its parent_id branch

    Args:
        db_path (Path): SQLite database path
        target (str): session_key, source_path, session_id, or unique prefix
        seq (int | None): Center message sequence number (default: start of session)
        window (int): Number of messages before and after seq when branch is False
        limit (int | None): Optional max messages returned (defaults to 20 when seq is None)
        branch (bool): Walk ancestor/descendant lineage via parent_id instead of flat seq window
        roles (tuple[str, ...]): Optional role filter applied to returned messages
        include_empty (bool): Include empty tool-only assistant turns when True
        max_chars (int | None): Collapse injected XML blocks and cap each message to N chars

    Returns:
        Dictionary with session metadata, ordered message rows, and any branch_points on the path
    """
    branch_points: list[dict[str, Any]] = []
    with open_db(db_path, read_only=True) as con:
        session_row = resolve_session(con, target)
        session_key = str(session_row["session_key"])

        if branch and seq is not None:
            all_rows = con.execute(
                """
                SELECT seq, line_no, entry_id, parent_id, role, timestamp, model, text
                FROM messages
                WHERE session_key = ?
                ORDER BY seq ASC
                """,
                (session_key,),
            ).fetchall()
            selected, branch_points = _select_branch_rows(all_rows, seq)
            selected = _filter_context_rows(selected, roles=roles, include_empty=include_empty)
            if limit is not None:
                selected = selected[: max(1, limit)]
        else:
            selected = _query_flat_context(
                con,
                session_key,
                seq=seq,
                window=window,
                limit=limit,
                roles=roles,
                include_empty=include_empty,
            )

        messages = [dict(row) for row in selected]
        if max_chars is not None:
            bound = max(1, max_chars)
            for msg in messages:
                msg["text"] = _truncate_message_text(str(msg.get("text") or ""), bound)

        return {
            "session": dict(session_row),
            "messages": messages,
            "branch_points": branch_points,
        }


def list_sessions(
    db_path: Path,
    *,
    agents: tuple[str, ...] = (),
    project: str | None = None,
    since: str | None = None,
    until: str | None = None,
    tool: str | None = None,
    has_errors: bool = False,
    limit: int = 20,
) -> dict[str, Any]:
    """
    Browse indexed sessions ordered by most recent activity without requiring a search keyword

    Args:
        db_path (Path): SQLite database path
        agents (tuple[str, ...]): Optional agent filter
        project (str | None): Optional project or cwd substring filter
        since (str | None): Include sessions ending on or after ISO date/timestamp
        until (str | None): Include sessions starting on or before ISO date/timestamp
        tool (str | None): Include sessions that invoked this tool name
        has_errors (bool): Include only sessions with tool errors
        limit (int): Maximum sessions returned

    Returns:
        Dictionary with ordered session rows including first_user_preview
    """
    clauses: list[str] = []
    params: list[Any] = []

    if agents:
        placeholders = ", ".join("?" for _ in agents)
        clauses.append(f"s.agent IN ({placeholders})")
        params.extend(agents)
    if project:
        pattern = f"%{project}%"
        clauses.append("(lower(coalesce(s.project, '')) LIKE lower(?) OR lower(coalesce(s.cwd, '')) LIKE lower(?))")
        params.extend([pattern, pattern])
    if since:
        clauses.append("s.ended_at >= ?")
        params.append(since)
    if until:
        until_bound = f"{until}T23:59:59.999Z" if len(until) == 10 else until
        clauses.append("s.started_at <= ?")
        params.append(until_bound)
    if has_errors:
        clauses.append("s.tool_error_count > 0")
    if tool:
        clauses.append(
            "EXISTS (SELECT 1 FROM tool_calls tc "
            "WHERE tc.session_key = s.session_key AND lower(tc.tool_name) = lower(?))"
        )
        params.append(tool)

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    sql = f"""
    SELECT
        s.session_key,
        s.source_path,
        s.session_id,
        s.agent,
        s.project,
        s.cwd,
        s.git_branch,
        s.git_commit,
        s.started_at,
        s.ended_at,
        s.message_count,
        s.user_message_count,
        s.tool_call_count,
        s.tool_error_count,
        (
            SELECT m.text FROM messages m
            WHERE m.session_key = s.session_key
              AND m.role = 'user'
              AND m.text != ''
              AND m.text NOT LIKE '<local-command-caveat>%'
              AND m.text NOT LIKE '<command-name>%'
              AND m.text NOT LIKE '<local-command-stdout>%'
            ORDER BY m.seq ASC
            LIMIT 1
        ) AS first_user_text
    FROM sessions s
    {where_sql}
    ORDER BY s.ended_at DESC, s.started_at DESC
    LIMIT ?
    """
    params.append(max(1, limit))

    with open_db(db_path, read_only=True) as con:
        rows = con.execute(sql, params).fetchall()

    results = []
    for row in rows:
        item = dict(row)
        raw_first = item.pop("first_user_text") or ""
        item["first_user_preview"] = _preview_text(str(raw_first), limit=120) if raw_first else ""
        results.append(item)

    return {"results": results}


def _walk_ancestors(center: sqlite3.Row, by_id: dict[str, sqlite3.Row]) -> set[int]:
    seqs: set[int] = set()
    cursor = center
    visited: set[str] = {str(center["entry_id"])}
    while cursor["parent_id"] and cursor["parent_id"] in by_id:
        parent_id = str(cursor["parent_id"])
        if parent_id in visited:
            break
        visited.add(parent_id)
        cursor = by_id[parent_id]
        seqs.add(int(cursor["seq"]))
    return seqs


def _walk_descendants(center: sqlite3.Row, children: dict[str, list[sqlite3.Row]], seen: set[int]) -> set[int]:
    seqs: set[int] = set()
    cursor = center
    while cursor["entry_id"] and cursor["entry_id"] in children:
        next_row = children[str(cursor["entry_id"])][-1]
        next_seq = int(next_row["seq"])
        if next_seq in seen or next_seq in seqs:
            break
        seqs.add(next_seq)
        cursor = next_row
    return seqs


def _preview_text(text: str, limit: int = 90) -> str:
    compact = " ".join(_collapse_wrappers(text).split())
    if not compact:
        return "[tool calls only]"
    return compact if len(compact) <= limit else compact[: limit - 3] + "..."


def _collect_branch_points(
    selected: list[sqlite3.Row],
    children: dict[str, list[sqlite3.Row]],
    keep_seqs: set[int],
) -> list[dict[str, Any]]:
    points: list[dict[str, Any]] = []
    for row in selected:
        entry_id = row["entry_id"]
        if not entry_id or entry_id not in children:
            continue
        siblings = [child for child in children[str(entry_id)] if int(child["seq"]) not in keep_seqs]
        if not siblings:
            continue
        points.append(
            {
                "at_seq": int(row["seq"]),
                "at_entry_id": str(entry_id),
                "other_branches": [
                    {
                        "seq": int(child["seq"]),
                        "entry_id": str(child["entry_id"]),
                        "role": str(child["role"]),
                        "timestamp": child["timestamp"],
                        "preview": _preview_text(str(child["text"] or "")),
                    }
                    for child in siblings
                ],
            }
        )
    return points


def _select_branch_rows(all_rows: list[sqlite3.Row], center_seq: int) -> tuple[list[sqlite3.Row], list[dict[str, Any]]]:
    center = next((row for row in all_rows if row["seq"] == center_seq), None)
    if center is None:
        return [], []
    if not center["entry_id"]:
        return [row for row in all_rows if abs(row["seq"] - center_seq) <= 5], []

    by_id = {str(row["entry_id"]): row for row in all_rows if row["entry_id"]}
    children: dict[str, list[sqlite3.Row]] = {}
    for row in all_rows:
        if row["parent_id"]:
            children.setdefault(str(row["parent_id"]), []).append(row)

    keep_seqs: set[int] = {int(center["seq"])}
    keep_seqs.update(_walk_ancestors(center, by_id))
    keep_seqs.update(_walk_descendants(center, children, keep_seqs))
    selected = [row for row in all_rows if row["seq"] in keep_seqs]
    branch_points = _collect_branch_points(selected, children, keep_seqs)
    return selected, branch_points


def get_stats(db_path: Path) -> dict[str, Any]:
    """Return corpus summary counts by agent and database file size"""
    with open_db(db_path, read_only=True) as con:
        totals = dict(
            con.execute(
                """
                SELECT
                    count(*) AS sessions,
                    coalesce(sum(message_count), 0) AS messages,
                    coalesce(sum(user_message_count), 0) AS user_messages,
                    coalesce(sum(tool_call_count), 0) AS tool_calls,
                    coalesce(sum(tool_error_count), 0) AS tool_errors,
                    coalesce(sum(compaction_count), 0) AS compactions,
                    coalesce(sum(branch_summary_count), 0) AS branch_summaries,
                    min(started_at) AS earliest,
                    max(ended_at) AS latest
                FROM sessions
                """
            ).fetchone()
        )
        by_agent = [
            dict(row)
            for row in con.execute(
                """
                SELECT
                    agent,
                    count(*) AS sessions,
                    coalesce(sum(message_count), 0) AS messages,
                    coalesce(sum(user_message_count), 0) AS user_messages,
                    coalesce(sum(tool_call_count), 0) AS tool_calls,
                    coalesce(sum(tool_error_count), 0) AS tool_errors,
                    max(ended_at) AS latest
                FROM sessions
                GROUP BY agent
                ORDER BY sessions DESC
                """
            ).fetchall()
        ]

    return {
        "db_path": str(db_path),
        "db_size_bytes": db_path.stat().st_size if db_path.exists() else 0,
        "totals": totals,
        "by_agent": by_agent,
        "duckdb_attach": f"ATTACH '{db_path}' AS sessions (TYPE sqlite, READ_ONLY);",
    }

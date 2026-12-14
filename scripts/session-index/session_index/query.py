"""FTS5 query builder and BM25 search over indexed session messages"""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .db import open_db

FTS5_KEYWORDS = frozenset({"AND", "OR", "NOT", "NEAR"})
PLAIN_WORD_RE = re.compile(r"^[A-Za-z0-9]+$")
PREFIX_WORD_RE = re.compile(r"^[A-Za-z0-9]+\*$")
QUERY_TOKEN_RE = re.compile(r'\(|\)|-"[^"]*"|"[^"]*"|-[^\s()]+|[^\s()]+')


@dataclass(frozen=True)
class SearchFilters:
    """Structured filters applied alongside BM25 message retrieval"""

    roles: tuple[str, ...] = ()
    agents: tuple[str, ...] = ()
    project: str | None = None
    model: str | None = None
    since: str | None = None
    until: str | None = None
    tool: str | None = None
    has_errors: bool = False


def _format_fts_atom(token: str, *, is_phrase: bool) -> str | None:
    cleaned = token.replace('"', " ").strip()
    if not cleaned:
        return None
    if is_phrase:
        return f'"{cleaned}"'
    if PREFIX_WORD_RE.match(cleaned):
        return cleaned
    if PLAIN_WORD_RE.match(cleaned) and cleaned.upper() not in FTS5_KEYWORDS:
        return cleaned
    return f'"{cleaned}"'


def _parse_token_atom(raw: str) -> tuple[bool, str | None]:
    negated = raw.startswith("-") and len(raw) > 1
    body = raw[1:] if negated else raw
    is_phrase = body.startswith('"') and body.endswith('"') and len(body) >= 2
    inner = body[1:-1] if is_phrase else body
    return negated, _format_fts_atom(inner, is_phrase=is_phrase)


def _finalize_fts_expression(tokens: list[str], negatives: list[str]) -> str:
    positive_atoms = [tok for tok in tokens if tok not in ("(", ")", "AND", "OR")]
    if not positive_atoms:
        raise ValueError("Search query must include at least one positive term")

    positive_expr = " ".join(tokens).replace("( ", "(").replace(" )", ")")
    if not negatives:
        return positive_expr

    if " OR " in positive_expr and not (positive_expr.startswith("(") and positive_expr.endswith(")")):
        positive_expr = f"({positive_expr})"
    neg_suffix = " ".join(f"NOT {neg}" for neg in negatives)
    return f"{positive_expr} {neg_suffix}"


@dataclass
class _QueryBuilder:
    tokens: list[str]
    negatives: list[str]
    paren_depth: int = 0
    pending_or: bool = False
    need_op: bool = False

    def feed(self, raw: str) -> None:
        if raw == "(":
            self._push_open()
        elif raw == ")":
            self._push_close()
        elif raw == "OR" and self.need_op:
            self.pending_or = True
        else:
            self._push_atom(raw)

    def _push_open(self) -> None:
        if self.need_op:
            self.tokens.append("OR" if self.pending_or else "AND")
        self.tokens.append("(")
        self.paren_depth += 1
        self.pending_or = False
        self.need_op = False

    def _push_close(self) -> None:
        if self.paren_depth == 0:
            raise ValueError("Unmatched closing parenthesis in search query")
        self.tokens.append(")")
        self.paren_depth -= 1
        self.pending_or = False
        self.need_op = True

    def _push_atom(self, raw: str) -> None:
        negated, atom = _parse_token_atom(raw)
        if not atom:
            return
        if negated:
            self.negatives.append(atom)
            self.pending_or = False
            return
        if self.need_op:
            self.tokens.append("OR" if self.pending_or else "AND")
        self.tokens.append(atom)
        self.pending_or = False
        self.need_op = True


def build_fts5_query(raw_query: str) -> str:
    """
    Convert a user search string into a safe SQLite FTS5 MATCH expression

    Preserves quoted phrases, parenthesized groups, -negation, explicit OR, prefix*,
    and exact adjacent token matching for identifiers containing underscores, hyphens,
    dots, or slashes.

    Args:
        raw_query (str): Raw search query from the CLI

    Returns:
        SQLite FTS5 MATCH query string

    Raises:
        ValueError: When no searchable positive terms remain or parentheses are unbalanced
    """
    builder = _QueryBuilder(tokens=[], negatives=[])
    for raw in QUERY_TOKEN_RE.findall(raw_query):
        builder.feed(raw)
    if builder.paren_depth != 0:
        raise ValueError("Unclosed parenthesis in search query")
    return _finalize_fts_expression(builder.tokens, builder.negatives)


def _build_filter_sql(filters: SearchFilters) -> tuple[list[str], list[Any]]:
    clauses: list[str] = []
    params: list[Any] = []

    if filters.roles:
        placeholders = ", ".join("?" for _ in filters.roles)
        clauses.append(f"m.role IN ({placeholders})")
        params.extend(filters.roles)

    if filters.agents:
        placeholders = ", ".join("?" for _ in filters.agents)
        clauses.append(f"s.agent IN ({placeholders})")
        params.extend(filters.agents)

    if filters.project:
        pattern = f"%{filters.project}%"
        clauses.append("(lower(coalesce(s.project, '')) LIKE lower(?) OR lower(coalesce(s.cwd, '')) LIKE lower(?))")
        params.extend([pattern, pattern])

    if filters.model:
        clauses.append("lower(coalesce(m.model, '')) LIKE lower(?)")
        params.append(f"%{filters.model}%")

    if filters.since:
        clauses.append("coalesce(m.timestamp, s.started_at) >= ?")
        params.append(filters.since)

    if filters.until:
        until_bound = f"{filters.until}T23:59:59.999Z" if len(filters.until) == 10 else filters.until
        clauses.append("coalesce(m.timestamp, s.ended_at) <= ?")
        params.append(until_bound)

    if filters.has_errors:
        clauses.append("s.tool_error_count > 0")

    if filters.tool:
        clauses.append(
            "EXISTS (SELECT 1 FROM tool_calls tc "
            "WHERE tc.session_key = s.session_key AND lower(tc.tool_name) = lower(?))"
        )
        params.append(filters.tool)

    return clauses, params


def _normalize_bm25(raw_bm25: float) -> float:
    magnitude = abs(raw_bm25)
    return round(magnitude / (1.0 + magnitude), 4)


def _search_sql(where_sql: str, *, group_by_session: bool) -> str:
    if group_by_session:
        # Rank on lightweight key columns first; defer snippet() until after LIMIT so FTS5 never reads
        # full message bodies for discarded matches
        return f"""
        WITH hits AS (
            SELECT
                m.id AS message_id,
                m.session_key,
                m.seq,
                s.ended_at,
                bm25(messages_fts) AS raw_bm25
            FROM messages_fts
            JOIN messages m ON m.id = messages_fts.rowid
            JOIN sessions s ON s.session_key = m.session_key
            WHERE {where_sql}
        ),
        ranked AS (
            SELECT
                message_id,
                session_key,
                ended_at,
                raw_bm25,
                ROW_NUMBER() OVER (PARTITION BY session_key ORDER BY raw_bm25 ASC, seq ASC) AS rn,
                COUNT(*) OVER (PARTITION BY session_key) AS hit_count
            FROM hits
        ),
        top_hits AS (
            SELECT message_id, raw_bm25, hit_count
            FROM ranked
            WHERE rn = 1
            ORDER BY raw_bm25 ASC, ended_at DESC
            LIMIT ?
        )
        SELECT
            m.id AS message_id,
            m.session_key,
            m.seq,
            m.line_no,
            m.entry_id,
            m.role,
            m.model,
            m.timestamp AS message_timestamp,
            s.session_id,
            s.agent,
            s.project,
            s.cwd,
            s.git_branch,
            s.git_commit,
            s.started_at,
            s.ended_at,
            s.source_path,
            s.message_count,
            s.tool_error_count,
            t.raw_bm25,
            t.hit_count
        FROM top_hits t
        JOIN messages m ON m.id = t.message_id
        JOIN sessions s ON s.session_key = m.session_key
        ORDER BY t.raw_bm25 ASC, s.ended_at DESC
        """

    return f"""
    WITH top_hits AS (
        SELECT
            m.id AS message_id,
            bm25(messages_fts) AS raw_bm25,
            coalesce(m.timestamp, s.ended_at) AS sort_ts
        FROM messages_fts
        JOIN messages m ON m.id = messages_fts.rowid
        JOIN sessions s ON s.session_key = m.session_key
        WHERE {where_sql}
        ORDER BY raw_bm25 ASC, sort_ts DESC
        LIMIT ?
    )
    SELECT
        m.id AS message_id,
        m.session_key,
        m.seq,
        m.line_no,
        m.entry_id,
        m.role,
        m.model,
        m.timestamp AS message_timestamp,
        s.session_id,
        s.agent,
        s.project,
        s.cwd,
        s.git_branch,
        s.git_commit,
        s.started_at,
        s.ended_at,
        s.source_path,
        s.message_count,
        s.tool_error_count,
        t.raw_bm25,
        1 AS hit_count
    FROM top_hits t
    JOIN messages m ON m.id = t.message_id
    JOIN sessions s ON s.session_key = m.session_key
    ORDER BY t.raw_bm25 ASC, coalesce(m.timestamp, s.ended_at) DESC
    """


def search_index(
    db_path: Path,
    query: str,
    *,
    filters: SearchFilters | None = None,
    limit: int = 20,
    group_by_session: bool = True,
    raw_fts: bool = False,
) -> dict[str, Any]:
    """
    Search indexed session messages using SQLite FTS5 BM25

    Args:
        db_path (Path): SQLite database path
        query (str): User search query (or raw FTS5 syntax when raw_fts=True)
        filters (SearchFilters | None): Optional structured SQL filters
        limit (int): Maximum results to return
        group_by_session (bool): Return best hit per session when True, or raw messages when False
        raw_fts (bool): Pass query directly to FTS5 MATCH without translation

    Returns:
        Dictionary with fts_query and ranked result rows
    """
    active_filters = filters or SearchFilters()
    fts_query = query.strip() if raw_fts else build_fts5_query(query)
    filter_clauses, filter_params = _build_filter_sql(active_filters)
    where_sql = " AND ".join(["messages_fts MATCH ?", *filter_clauses])
    sql = _search_sql(where_sql, group_by_session=group_by_session)

    with open_db(db_path, read_only=True) as con:
        rows = con.execute(sql, [fts_query, *filter_params, limit]).fetchall()
        snippets: dict[int, str] = {}
        for row in rows:
            mid = int(row["message_id"])
            snip_row = con.execute(
                "SELECT snippet(messages_fts, 0, '[', ']', '...', 24) "
                "FROM messages_fts WHERE messages_fts MATCH ? AND rowid = ?",
                (fts_query, mid),
            ).fetchone()
            snippets[mid] = str(snip_row[0]) if snip_row and snip_row[0] is not None else ""

    results = []
    for row in rows:
        item = dict(row)
        raw_bm25 = float(item.pop("raw_bm25"))
        item["bm25"] = round(raw_bm25, 4)
        item["score"] = _normalize_bm25(raw_bm25)
        item["snippet"] = snippets.get(int(item["message_id"]), "")
        results.append(item)

    return {
        "query": query,
        "fts_query": fts_query,
        "group_by_session": group_by_session,
        "results": results,
    }

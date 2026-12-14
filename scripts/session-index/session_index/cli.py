"""Command-line interface for session-index"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

from .db import DEFAULT_DB_PATH, default_roots, get_session_context, get_stats, list_sessions, sync_corpus
from .query import SearchFilters, search_index


def _parse_roots(root_args: list[str] | None) -> dict[str, Path]:
    if not root_args:
        return default_roots()
    roots: dict[str, Path] = {}
    for spec in root_args:
        if "=" not in spec:
            raise ValueError(f"Expected --root AGENT=PATH, got {spec!r}")
        agent, raw_path = spec.split("=", 1)
        roots[agent.strip()] = Path(raw_path).expanduser()
    return roots


def _add_common_flags(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--db",
        type=Path,
        default=DEFAULT_DB_PATH,
        help=f"SQLite index path (default: {DEFAULT_DB_PATH})",
    )
    parser.add_argument(
        "--root",
        action="append",
        metavar="AGENT=PATH",
        help="Override source roots (repeatable, e.g. --root pi=~/.pi/agent/sessions)",
    )
    parser.add_argument("--json", action="store_true", help="Emit JSON output")


def _format_bytes(size: int) -> str:
    if size >= 1024**3:
        return f"{size / 1024**3:.2f} GiB"
    if size >= 1024**2:
        return f"{size / 1024**2:.1f} MiB"
    if size >= 1024:
        return f"{size / 1024:.1f} KiB"
    return f"{size} B"


def _cmd_sync(args: argparse.Namespace) -> int:
    roots = _parse_roots(args.root)
    summary = sync_corpus(args.db, roots, force=args.force)
    if args.json:
        print(json.dumps(summary.to_dict(), indent=2))
        return 0

    print(
        f"Synced {summary.db_path} in {summary.elapsed_s:.2f}s "
        f"(indexed={summary.indexed}, unchanged={summary.unchanged}, "
        f"removed={summary.removed}, skipped={summary.skipped}, failed={summary.failed}, "
        f"size={_format_bytes(summary.db_size_bytes)})"
    )
    return 0


def _print_search_results(results: list[dict[str, Any]], *, files_only: bool, show_messages: bool) -> None:
    if not results:
        print("No matching sessions found.")
        return

    if files_only:
        for row in results:
            date_part = (row.get("ended_at") or "")[:10]
            project = row.get("project") or "-"
            print(f"{row['score']:.2f}\t{row['agent']}\t{date_part}\t{project}\t{row['source_path']}")
        return

    for idx, row in enumerate(results, start=1):
        date_part = (row.get("message_timestamp") or row.get("ended_at") or "")[:16].replace("T", " ")
        project = row.get("project") or "-"
        hits_part = f" hits={row['hit_count']}" if not show_messages else ""
        snippet = " ".join(str(row.get("snippet") or "").split())
        print(
            f"{idx}. [{row['score']:.2f}] {row['agent']} | {project} | {date_part} | "
            f"{row['role']} seq={row['seq']} line={row['line_no']}{hits_part}"
        )
        print(f"   {row['session_key']} ({row['source_path']})")
        if snippet:
            print(f"   {snippet}")


def _cmd_search(args: argparse.Namespace) -> int:
    roots = _parse_roots(args.root)
    if not args.no_sync or not args.db.exists():
        sync_corpus(args.db, roots)

    filters = SearchFilters(
        roles=tuple(args.role or ()),
        agents=tuple(args.agent or ()),
        project=args.project,
        model=args.model,
        since=args.since,
        until=args.until,
        tool=args.tool,
        has_errors=args.has_errors,
    )
    payload = search_index(
        args.db,
        " ".join(args.query),
        filters=filters,
        limit=args.limit,
        group_by_session=not args.messages,
        raw_fts=args.raw_fts,
    )
    if args.json:
        print(json.dumps(payload, indent=2))
        return 0

    _print_search_results(payload["results"], files_only=args.files, show_messages=args.messages)
    return 0


def _print_list_results(results: list[dict[str, Any]], *, files_only: bool) -> None:
    if not results:
        print("No matching sessions found.")
        return

    if files_only:
        for row in results:
            date_part = (row.get("ended_at") or "")[:10]
            project = row.get("project") or "-"
            print(f"{date_part}\t{row['agent']}\t{project}\t{row['user_message_count']}u\t{row['source_path']}")
        return

    for idx, row in enumerate(results, start=1):
        ended = (row.get("ended_at") or "")[:16].replace("T", " ")
        project = row.get("project") or "-"
        print(
            f"{idx}. {ended} | {row['agent']} | {project} | "
            f"user={row['user_message_count']} msgs={row['message_count']} errors={row['tool_error_count']}"
        )
        print(f"   {row['session_key']} ({row['source_path']})")
        if row.get("first_user_preview"):
            print(f"   {row['first_user_preview']}")


def _cmd_list(args: argparse.Namespace) -> int:
    roots = _parse_roots(args.root)
    if not args.no_sync or not args.db.exists():
        sync_corpus(args.db, roots)

    payload = list_sessions(
        args.db,
        agents=tuple(args.agent or ()),
        project=args.project,
        since=args.since,
        until=args.until,
        tool=args.tool,
        has_errors=args.has_errors,
        limit=args.limit,
    )
    if args.json:
        print(json.dumps(payload, indent=2))
        return 0

    _print_list_results(payload["results"], files_only=args.files)
    return 0


def _print_branch_points(branch_points: list[dict[str, Any]]) -> None:
    if not branch_points:
        return
    print("Branch points on this path (alternative continuations):")
    for point in branch_points:
        for alt in point["other_branches"]:
            print(
                f"  from seq={point['at_seq']} ({point['at_entry_id']}) -> "
                f"seq={alt['seq']} ({alt['entry_id']}) [{alt['role']}]: {alt['preview']}"
            )


def _cmd_context(args: argparse.Namespace) -> int:
    roots = _parse_roots(args.root)
    if not args.db.exists():
        sync_corpus(args.db, roots)

    data = get_session_context(
        args.db,
        args.session,
        seq=args.seq,
        window=args.window,
        limit=args.limit,
        branch=args.branch,
        roles=tuple(args.role or ()),
        include_empty=args.include_empty,
        max_chars=args.max_chars,
    )
    if args.json:
        print(json.dumps(data, indent=2))
        return 0

    session = data["session"]
    print(f"Session: {session['session_key']}")
    print(f"Source:  {session['source_path']}")
    print(
        f"Meta:    agent={session['agent']} project={session.get('project') or '-'} "
        f"started={session.get('started_at') or '-'} errors={session['tool_error_count']}"
    )
    print()
    for msg in data["messages"]:
        ts = (msg.get("timestamp") or "")[:19].replace("T", " ")
        model_tag = f" ({msg['model']})" if msg.get("model") else ""
        body = msg["text"] if msg["text"] else "[tool calls only]"
        print(f"[seq={msg['seq']} line={msg['line_no']} {ts}] {msg['role'].upper()}{model_tag}:")
        print(body)
        print()
    _print_branch_points(data.get("branch_points") or [])
    return 0


def _cmd_stats(args: argparse.Namespace) -> int:
    roots = _parse_roots(args.root)
    if not args.no_sync or not args.db.exists():
        sync_corpus(args.db, roots)

    stats = get_stats(args.db)
    if args.json:
        print(json.dumps(stats, indent=2))
        return 0

    totals = stats["totals"]
    print(f"Index: {stats['db_path']} ({_format_bytes(stats['db_size_bytes'])})")
    print(
        f"Total: {totals['sessions']} sessions, {totals['messages']} messages "
        f"({totals['user_messages']} user), {totals['tool_calls']} tool calls "
        f"({totals['tool_errors']} errors), {totals['compactions']} compactions, "
        f"{totals['branch_summaries']} branch summaries"
    )
    print(f"Range: {totals['earliest']} .. {totals['latest']}")
    print()
    for row in stats["by_agent"]:
        print(
            f"  {row['agent']:<7} sessions={row['sessions']:<5} messages={row['messages']:<7} "
            f"user={row['user_messages']:<6} tools={row['tool_calls']:<7} errors={row['tool_errors']:<5} "
            f"latest={(row['latest'] or '-')[:19]}"
        )
    print()
    print(f"DuckDB: {stats['duckdb_attach']}")
    return 0


def build_parser() -> argparse.ArgumentParser:
    """Build top-level argument parser for session-index"""
    parser = argparse.ArgumentParser(
        prog="session-index",
        description="Incremental SQLite WAL + FTS5 session index with DuckDB ATTACH analytics support",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_sync = sub.add_parser("sync", help="Incrementally index Pi, Claude, Codex, and agy session files")
    _add_common_flags(p_sync)
    p_sync.add_argument("--force", action="store_true", help="Re-parse all files regardless of mtime/size")
    p_sync.set_defaults(func=_cmd_sync)

    p_search = sub.add_parser("search", help="BM25 full-text search over indexed session messages")
    p_search.add_argument("query", nargs="+", help="Search query (supports quotes, -exclude, OR, prefix*)")
    _add_common_flags(p_search)
    p_search.add_argument("-n", "--limit", type=int, default=20, help="Max results (default: 20)")
    p_search.add_argument("--no-sync", action="store_true", help="Skip incremental sync before searching")
    p_search.add_argument("--messages", action="store_true", help="Return individual messages instead of grouping")
    p_search.add_argument("--files", action="store_true", help="Compact one-line-per-session discovery output")
    p_search.add_argument("--raw-fts", action="store_true", help="Pass query directly to SQLite FTS5 MATCH")
    p_search.add_argument(
        "--role",
        action="append",
        choices=("user", "assistant", "branch_summary", "compact_summary"),
        help="Filter by message role (repeatable)",
    )
    p_search.add_argument(
        "--agent",
        action="append",
        choices=("pi", "claude", "codex", "agy"),
        help="Filter by agent source (repeatable)",
    )
    p_search.add_argument("--project", help="Filter by project or cwd substring")
    p_search.add_argument("--model", help="Filter by model substring")
    p_search.add_argument("--since", help="Filter messages on or after ISO date/timestamp (e.g. 2026-12-01)")
    p_search.add_argument("--until", help="Filter messages on or before ISO date/timestamp")
    p_search.add_argument("--tool", help="Filter to sessions that invoked a specific tool name")
    p_search.add_argument("--has-errors", action="store_true", help="Filter to sessions with tool errors")
    p_search.set_defaults(func=_cmd_search)

    p_list = sub.add_parser("list", help="Browse indexed sessions by recency without a search keyword")
    _add_common_flags(p_list)
    p_list.add_argument("-n", "--limit", type=int, default=20, help="Max sessions (default: 20)")
    p_list.add_argument("--no-sync", action="store_true", help="Skip incremental sync before listing")
    p_list.add_argument("--files", action="store_true", help="Compact one-line-per-session output")
    p_list.add_argument(
        "--agent",
        action="append",
        choices=("pi", "claude", "codex", "agy"),
        help="Filter by agent source (repeatable)",
    )
    p_list.add_argument("--project", help="Filter by project or cwd substring")
    p_list.add_argument("--since", help="Filter sessions ending on or after ISO date/timestamp")
    p_list.add_argument("--until", help="Filter sessions starting on or before ISO date/timestamp")
    p_list.add_argument("--tool", help="Filter to sessions that invoked a specific tool name")
    p_list.add_argument("--has-errors", action="store_true", help="Filter to sessions with tool errors")
    p_list.set_defaults(func=_cmd_list)

    p_ctx = sub.add_parser("context", help="Inspect messages around a hit or along its parent_id branch")
    p_ctx.add_argument("session", help="session_key, source_path, session_id, or unique prefix")
    _add_common_flags(p_ctx)
    p_ctx.add_argument("--seq", type=int, help="Center message seq number")
    p_ctx.add_argument("--window", type=int, default=5, help="Messages before and after seq (default: 5)")
    p_ctx.add_argument("-n", "--limit", type=int, default=None, help="Max messages returned (default: 20 when --seq omitted)")
    p_ctx.add_argument(
        "--max-chars",
        type=int,
        default=None,
        help="Collapse injected <skill>/<file> blocks and truncate each message to N chars",
    )
    p_ctx.add_argument("--branch", action="store_true", help="Follow parent_id lineage instead of flat seq window")
    p_ctx.add_argument(
        "--role",
        action="append",
        choices=("user", "assistant", "branch_summary", "compact_summary"),
        help="Filter returned messages by role (repeatable)",
    )
    p_ctx.add_argument(
        "--include-empty",
        action="store_true",
        help="Include empty tool-only assistant turns (omitted by default)",
    )
    p_ctx.set_defaults(func=_cmd_context)

    p_stats = sub.add_parser("stats", help="Show corpus counts by agent and DuckDB ATTACH command")
    _add_common_flags(p_stats)
    p_stats.add_argument("--no-sync", action="store_true", help="Skip incremental sync before showing stats")
    p_stats.set_defaults(func=_cmd_stats)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args))
    except ValueError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2

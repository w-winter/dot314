"""Normalized session dataclasses and shared JSONL extraction helpers"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

MAX_TARGET_CHARS = 300
MAX_ERROR_EXCERPT_CHARS = 500
ENVIRONMENT_CONTEXT_END = "</environment_context>"
LEADING_CODEX_PREAMBLE_PREFIXES = (
    "# AGENTS.md instructions",
    "<INSTRUCTIONS>",
    "<user_instructions>",
    "<environment_context>",
)
CLAUDE_SKIP_PREFIXES = (
    "Caveat:",
    "This session is being continued",
    "With your Claude Max subscription",
    "[Request interrupted",
)
AGY_USER_REQUEST_RE = re.compile(r"<USER_REQUEST>\s*(.*?)\s*</USER_REQUEST>", re.DOTALL)
AGY_USER_REQUEST_OPEN_RE = re.compile(r"^\s*<USER_REQUEST>\s*")
AGY_ERROR_STATUSES = frozenset({"ERROR", "INVALID"})
DATA_URI_RE = re.compile(r"data:image/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+")
TARGET_KEYS = ("path", "file_path", "target_file", "command", "cmd", "CommandLine", "pattern", "query", "url", "code")


@dataclass
class ParsedMessage:
    """Single searchable prose message or summary inside a session"""

    seq: int
    line_no: int
    role: str
    text: str
    entry_id: str | None = None
    parent_id: str | None = None
    timestamp: str | None = None
    provider: str | None = None
    model: str | None = None
    stop_reason: str | None = None
    input_tokens: int | None = None
    output_tokens: int | None = None
    cache_read_tokens: int | None = None
    cache_write_tokens: int | None = None
    cost_usd: float | None = None


@dataclass
class ParsedToolCall:
    """Metadata-only record for one tool invocation and its outcome"""

    seq: int
    line_no: int
    tool_name: str
    message_entry_id: str | None = None
    tool_call_id: str | None = None
    target: str | None = None
    is_error: bool = False
    result_bytes: int | None = None
    error_excerpt: str | None = None
    timestamp: str | None = None


@dataclass
class ParsedSession:
    """Normalized session metadata, messages, and tool calls ready for SQLite ingest"""

    session_key: str
    source_path: str
    session_id: str
    agent: str
    mtime_ns: int
    size_bytes: int
    project: str | None = None
    cwd: str | None = None
    parent_session: str | None = None
    git_branch: str | None = None
    git_commit: str | None = None
    started_at: str | None = None
    ended_at: str | None = None
    compaction_count: int = 0
    branch_summary_count: int = 0
    messages: list[ParsedMessage] = field(default_factory=list)
    tool_calls: list[ParsedToolCall] = field(default_factory=list)


def normalize_timestamp(value: Any) -> str | None:
    """Normalize epoch milliseconds or ISO timestamps to UTC ISO-8601 strings"""
    if value is None or value == "":
        return None
    if isinstance(value, (int, float)):
        seconds = value / 1000.0 if value > 10_000_000_000 else float(value)
        try:
            dt = datetime.fromtimestamp(seconds, tz=UTC)
        except (OSError, OverflowError, ValueError):
            return None
        return dt.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
    if isinstance(value, str):
        raw = value.strip()
        if not raw:
            return None
        try:
            dt = datetime.fromisoformat(raw)
        except ValueError:
            return raw
        dt = dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt.astimezone(UTC)
        return dt.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
    return None


def _clean_text(text: str) -> str:
    return DATA_URI_RE.sub("[image]", text).strip()


def _bounded_excerpt(text: str, limit: int = MAX_ERROR_EXCERPT_CHARS) -> str | None:
    cleaned = " ".join(text.strip().split())
    if not cleaned:
        return None
    if len(cleaned) <= limit:
        return cleaned
    return cleaned[: limit - 3] + "..."


def _content_byte_length(content: Any) -> int:
    if content is None:
        return 0
    if isinstance(content, str):
        return len(content.encode("utf-8", errors="ignore"))
    if isinstance(content, list):
        return sum(_content_byte_length(item) for item in content)
    if isinstance(content, dict):
        if isinstance(content.get("text"), str):
            return len(content["text"].encode("utf-8", errors="ignore"))
        return len(json.dumps(content, ensure_ascii=False).encode("utf-8", errors="ignore"))
    return len(str(content).encode("utf-8", errors="ignore"))


def _extract_result_text(content: Any) -> str:
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = [
            item if isinstance(item, str) else item["text"]
            for item in content
            if isinstance(item, str) or (isinstance(item, dict) and isinstance(item.get("text"), str))
        ]
        return "\n".join(parts)
    if isinstance(content, dict) and isinstance(content.get("text"), str):
        return content["text"]
    return str(content)


def _extract_tool_target(raw_args: Any) -> str | None:
    args = raw_args
    if isinstance(args, str):
        try:
            args = json.loads(args)
        except json.JSONDecodeError:
            return _bounded_excerpt(args, limit=MAX_TARGET_CHARS)
    if not isinstance(args, dict):
        return None
    for key in TARGET_KEYS:
        val = args.get(key)
        if isinstance(val, str) and val.strip():
            return _bounded_excerpt(val.strip().splitlines()[0], limit=MAX_TARGET_CHARS)
    return None


def _extract_text_blocks(content: Any) -> str:
    if content is None:
        return ""
    if isinstance(content, str):
        return _clean_text(content)
    if not isinstance(content, list):
        return ""
    parts = [
        _clean_text(item["text"])
        for item in content
        if isinstance(item, dict) and item.get("type") == "text" and isinstance(item.get("text"), str) and item["text"].strip()
    ]
    return "\n".join(parts)


def _derive_project(cwd: str | None, agent: str, path: Path) -> str | None:
    if cwd:
        name = Path(cwd.rstrip("/")).name
        if name:
            return name
    if agent == "agy" and len(path.parents) >= 3:
        return path.parents[2].name
    if agent not in ("pi", "claude"):
        return None
    stripped = path.parent.name.strip("-")
    if not stripped:
        return None
    if "-ww-" in stripped:
        return stripped.split("-ww-", 1)[1]
    return stripped.split("-")[-1] if agent == "pi" else stripped


def _iter_jsonl_with_lines(path: Path) -> list[tuple[int, dict[str, Any]]]:
    records: list[tuple[int, dict[str, Any]]] = []
    with path.open("r", encoding="utf-8", errors="replace") as handle:
        for line_no, raw_line in enumerate(handle, start=1):
            stripped = raw_line.strip()
            if not stripped:
                continue
            try:
                parsed = json.loads(stripped)
            except json.JSONDecodeError:
                continue
            if isinstance(parsed, dict):
                records.append((line_no, parsed))
    return records


def _resolve_kept_parents(messages: list[ParsedMessage], raw_parents: dict[str, str | None]) -> None:
    """Compress parent_id chains across skipped non-message entries so messages form a valid tree"""
    kept_ids = {msg.entry_id for msg in messages if msg.entry_id}
    for msg in messages:
        parent = msg.parent_id
        visited: set[str] = set()
        while parent and parent not in kept_ids and parent not in visited:
            visited.add(parent)
            parent = raw_parents.get(parent)
        msg.parent_id = parent if parent in kept_ids else None


def _finalize_timestamps(session: ParsedSession, timestamps: list[str], mtime_ns: int) -> None:
    valid = sorted(ts for ts in timestamps if ts)
    if valid:
        session.started_at = valid[0]
        session.ended_at = valid[-1]
        return
    fallback = datetime.fromtimestamp(mtime_ns / 1_000_000_000, tz=UTC)
    iso = fallback.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
    session.started_at = iso
    session.ended_at = iso


def _as_int(value: Any) -> int | None:
    return int(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _as_float(value: Any) -> float | None:
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _str_or_none(value: Any) -> str | None:
    return value if isinstance(value, str) and value else None


def _record_tool_outcome(
    session: ParsedSession,
    pending_tools: dict[str, ParsedToolCall],
    *,
    tool_call_id: str | None,
    tool_name: str,
    line_no: int,
    entry_id: str | None,
    is_error: bool,
    result_content: Any,
    timestamp: str | None,
) -> None:
    result_bytes = _content_byte_length(result_content)
    error_excerpt = _bounded_excerpt(_extract_result_text(result_content)) if is_error else None
    if tool_call_id and tool_call_id in pending_tools:
        tc = pending_tools.pop(tool_call_id)
        tc.is_error = is_error
        tc.result_bytes = result_bytes
        tc.error_excerpt = error_excerpt
        return

    session.tool_calls.append(
        ParsedToolCall(
            seq=len(session.tool_calls),
            line_no=line_no,
            tool_name=tool_name,
            message_entry_id=entry_id,
            tool_call_id=tool_call_id,
            is_error=is_error,
            result_bytes=result_bytes,
            error_excerpt=error_excerpt,
            timestamp=timestamp,
        )
    )

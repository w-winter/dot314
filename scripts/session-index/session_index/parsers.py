"""Structured JSONL parsers for Pi, Claude Code, Codex, and Antigravity sessions"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .models import (
    AGY_ERROR_STATUSES,
    AGY_USER_REQUEST_OPEN_RE,
    AGY_USER_REQUEST_RE,
    CLAUDE_SKIP_PREFIXES,
    ENVIRONMENT_CONTEXT_END,
    LEADING_CODEX_PREAMBLE_PREFIXES,
    ParsedMessage,
    ParsedSession,
    ParsedToolCall,
    _as_float,
    _as_int,
    _bounded_excerpt,
    _clean_text,
    _content_byte_length,
    _derive_project,
    _extract_text_blocks,
    _extract_tool_target,
    _finalize_timestamps,
    _iter_jsonl_with_lines,
    _record_tool_outcome,
    _resolve_kept_parents,
    _str_or_none,
    normalize_timestamp,
)


def _handle_pi_header(session: ParsedSession, rec: dict[str, Any]) -> None:
    if sid := _str_or_none(rec.get("id")):
        session.session_id = sid
    if cwd := _str_or_none(rec.get("cwd")):
        session.cwd = cwd
    if parent := _str_or_none(rec.get("parentSession")):
        session.parent_session = parent


def _handle_pi_summary(
    session: ParsedSession,
    rec: dict[str, Any],
    *,
    role: str,
    line_no: int,
    entry_id: str | None,
    parent_id: str | None,
    timestamp: str | None,
) -> None:
    if role == "branch_summary":
        session.branch_summary_count += 1
    else:
        session.compaction_count += 1
    summary = rec.get("summary")
    if isinstance(summary, str) and summary.strip():
        session.messages.append(
            ParsedMessage(
                seq=len(session.messages),
                line_no=line_no,
                role=role,
                text=_clean_text(summary),
                entry_id=entry_id,
                parent_id=parent_id,
                timestamp=timestamp,
            )
        )


def _handle_pi_assistant(
    session: ParsedSession,
    pending_tools: dict[str, ParsedToolCall],
    msg: dict[str, Any],
    *,
    line_no: int,
    entry_id: str | None,
    parent_id: str | None,
    timestamp: str | None,
) -> None:
    content = msg.get("content")
    text_parts: list[str] = []
    tool_count = 0
    if isinstance(content, str) and content.strip():
        text_parts.append(_clean_text(content))
    elif isinstance(content, list):
        for item in content:
            if not isinstance(item, dict):
                continue
            itype = item.get("type")
            if itype == "text" and isinstance(item.get("text"), str) and item["text"].strip():
                text_parts.append(_clean_text(item["text"]))
            elif itype == "toolCall":
                tool_count += 1
                tool_id = _str_or_none(item.get("id"))
                tc = ParsedToolCall(
                    seq=len(session.tool_calls),
                    line_no=line_no,
                    tool_name=str(item.get("name") or "unknown"),
                    message_entry_id=entry_id,
                    tool_call_id=tool_id,
                    target=_extract_tool_target(item.get("arguments")),
                    timestamp=timestamp,
                )
                session.tool_calls.append(tc)
                if tool_id:
                    pending_tools[tool_id] = tc

    usage = msg.get("usage") if isinstance(msg.get("usage"), dict) else {}
    if not text_parts and tool_count == 0 and not usage:
        return

    cost_obj = usage.get("cost") if isinstance(usage.get("cost"), dict) else {}
    session.messages.append(
        ParsedMessage(
            seq=len(session.messages),
            line_no=line_no,
            role="assistant",
            text="\n".join(text_parts),
            entry_id=entry_id,
            parent_id=parent_id,
            timestamp=timestamp,
            provider=_str_or_none(msg.get("provider")),
            model=_str_or_none(msg.get("model")),
            stop_reason=_str_or_none(msg.get("stopReason")),
            input_tokens=_as_int(usage.get("input")),
            output_tokens=_as_int(usage.get("output")),
            cache_read_tokens=_as_int(usage.get("cacheRead")),
            cache_write_tokens=_as_int(usage.get("cacheWrite")),
            cost_usd=_as_float(cost_obj.get("total")),
        )
    )


def _handle_pi_message(
    session: ParsedSession,
    pending_tools: dict[str, ParsedToolCall],
    msg: dict[str, Any],
    *,
    line_no: int,
    entry_id: str | None,
    parent_id: str | None,
    timestamp: str | None,
) -> None:
    role = msg.get("role")
    if role == "user":
        text = _extract_text_blocks(msg.get("content"))
        if text:
            session.messages.append(
                ParsedMessage(
                    seq=len(session.messages),
                    line_no=line_no,
                    role="user",
                    text=text,
                    entry_id=entry_id,
                    parent_id=parent_id,
                    timestamp=timestamp,
                )
            )
    elif role == "assistant":
        _handle_pi_assistant(
            session,
            pending_tools,
            msg,
            line_no=line_no,
            entry_id=entry_id,
            parent_id=parent_id,
            timestamp=timestamp,
        )
    elif role == "toolResult":
        _record_tool_outcome(
            session,
            pending_tools,
            tool_call_id=_str_or_none(msg.get("toolCallId") or msg.get("tool_call_id")),
            tool_name=str(msg.get("toolName") or "tool"),
            line_no=line_no,
            entry_id=entry_id,
            is_error=bool(msg.get("isError") or msg.get("is_error")),
            result_content=msg.get("content"),
            timestamp=timestamp,
        )


def _parse_pi(path: Path, session_key: str, mtime_ns: int, size_bytes: int) -> ParsedSession:
    session = ParsedSession(
        session_key=session_key,
        source_path=str(path),
        session_id=path.stem,
        agent="pi",
        mtime_ns=mtime_ns,
        size_bytes=size_bytes,
    )
    raw_parents: dict[str, str | None] = {}
    pending_tools: dict[str, ParsedToolCall] = {}
    timestamps: list[str] = []

    for line_no, rec in _iter_jsonl_with_lines(path):
        entry_id = _str_or_none(rec.get("id"))
        parent_id = _str_or_none(rec.get("parentId"))
        if entry_id:
            raw_parents[entry_id] = parent_id

        rec_ts = normalize_timestamp(rec.get("timestamp"))
        if rec_ts:
            timestamps.append(rec_ts)

        rtype = rec.get("type")
        if rtype == "session":
            _handle_pi_header(session, rec)
        elif rtype in ("branch_summary", "compaction"):
            role = "branch_summary" if rtype == "branch_summary" else "compact_summary"
            _handle_pi_summary(
                session, rec, role=role, line_no=line_no, entry_id=entry_id, parent_id=parent_id, timestamp=rec_ts
            )
        elif rtype == "message" and isinstance(rec.get("message"), dict):
            msg = rec["message"]
            msg_ts = normalize_timestamp(msg.get("timestamp")) or rec_ts
            if msg_ts:
                timestamps.append(msg_ts)
            _handle_pi_message(
                session, pending_tools, msg, line_no=line_no, entry_id=entry_id, parent_id=parent_id, timestamp=msg_ts
            )

    _resolve_kept_parents(session.messages, raw_parents)
    session.project = _derive_project(session.cwd, "pi", path)
    _finalize_timestamps(session, timestamps, mtime_ns)
    return session


def _clean_claude_user_text(raw: str) -> str | None:
    if "<command-name>" in raw or "<local-command-stdout>" in raw:
        return None
    cleaned = _clean_text(raw)
    if not cleaned or cleaned.startswith(CLAUDE_SKIP_PREFIXES):
        return None
    return cleaned


def _handle_claude_user(
    session: ParsedSession,
    pending_tools: dict[str, ParsedToolCall],
    content: Any,
    *,
    line_no: int,
    entry_id: str | None,
    parent_id: str | None,
    timestamp: str | None,
) -> None:
    text_parts: list[str] = []
    if isinstance(content, str):
        if cleaned := _clean_claude_user_text(content):
            text_parts.append(cleaned)
    elif isinstance(content, list):
        for item in content:
            if not isinstance(item, dict):
                continue
            itype = item.get("type")
            if itype == "text" and isinstance(item.get("text"), str):
                if cleaned := _clean_claude_user_text(item["text"]):
                    text_parts.append(cleaned)
            elif itype == "tool_result":
                _record_tool_outcome(
                    session,
                    pending_tools,
                    tool_call_id=_str_or_none(item.get("tool_use_id")),
                    tool_name="tool",
                    line_no=line_no,
                    entry_id=entry_id,
                    is_error=bool(item.get("is_error")),
                    result_content=item.get("content"),
                    timestamp=timestamp,
                )

    if text_parts:
        session.messages.append(
            ParsedMessage(
                seq=len(session.messages),
                line_no=line_no,
                role="user",
                text="\n".join(text_parts),
                entry_id=entry_id,
                parent_id=parent_id,
                timestamp=timestamp,
            )
        )


def _handle_claude_assistant(
    session: ParsedSession,
    pending_tools: dict[str, ParsedToolCall],
    msg: dict[str, Any],
    *,
    line_no: int,
    entry_id: str | None,
    parent_id: str | None,
    timestamp: str | None,
) -> None:
    content = msg.get("content")
    text_parts: list[str] = []
    tool_count = 0
    if isinstance(content, str) and content.strip():
        text_parts.append(_clean_text(content))
    elif isinstance(content, list):
        for item in content:
            if not isinstance(item, dict):
                continue
            itype = item.get("type")
            if itype == "text" and isinstance(item.get("text"), str) and item["text"].strip():
                text_parts.append(_clean_text(item["text"]))
            elif itype == "tool_use":
                tool_count += 1
                tool_id = _str_or_none(item.get("id"))
                tc = ParsedToolCall(
                    seq=len(session.tool_calls),
                    line_no=line_no,
                    tool_name=str(item.get("name") or "unknown"),
                    message_entry_id=entry_id,
                    tool_call_id=tool_id,
                    target=_extract_tool_target(item.get("input")),
                    timestamp=timestamp,
                )
                session.tool_calls.append(tc)
                if tool_id:
                    pending_tools[tool_id] = tc

    usage = msg.get("usage") if isinstance(msg.get("usage"), dict) else {}
    if not text_parts and tool_count == 0 and not usage:
        return

    session.messages.append(
        ParsedMessage(
            seq=len(session.messages),
            line_no=line_no,
            role="assistant",
            text="\n".join(text_parts),
            entry_id=entry_id,
            parent_id=parent_id,
            timestamp=timestamp,
            provider="anthropic",
            model=_str_or_none(msg.get("model")),
            stop_reason=_str_or_none(msg.get("stop_reason")),
            input_tokens=_as_int(usage.get("input_tokens")),
            output_tokens=_as_int(usage.get("output_tokens")),
            cache_read_tokens=_as_int(usage.get("cache_read_input_tokens")),
            cache_write_tokens=_as_int(usage.get("cache_creation_input_tokens")),
        )
    )


def _handle_claude_record(
    session: ParsedSession,
    pending_tools: dict[str, ParsedToolCall],
    rec: dict[str, Any],
    *,
    line_no: int,
    entry_id: str | None,
    parent_id: str | None,
    timestamp: str | None,
) -> None:
    if rec.get("isMeta") or rec.get("type") == "file-history-snapshot":
        return
    if rec.get("isCompactSummary"):
        session.compaction_count += 1
        msg = rec.get("message")
        content = msg.get("content") if isinstance(msg, dict) else ""
        if isinstance(content, str) and content.strip():
            session.messages.append(
                ParsedMessage(
                    seq=len(session.messages),
                    line_no=line_no,
                    role="compact_summary",
                    text=_clean_text(content),
                    entry_id=entry_id,
                    parent_id=parent_id,
                    timestamp=timestamp,
                )
            )
        return

    if rec.get("type") not in ("user", "assistant") or not isinstance(rec.get("message"), dict):
        return

    msg = rec["message"]
    role = msg.get("role")
    if role == "user":
        _handle_claude_user(
            session,
            pending_tools,
            msg.get("content"),
            line_no=line_no,
            entry_id=entry_id,
            parent_id=parent_id,
            timestamp=timestamp,
        )
    elif role == "assistant":
        _handle_claude_assistant(
            session,
            pending_tools,
            msg,
            line_no=line_no,
            entry_id=entry_id,
            parent_id=parent_id,
            timestamp=timestamp,
        )


def _parse_claude(path: Path, session_key: str, mtime_ns: int, size_bytes: int) -> ParsedSession:
    session = ParsedSession(
        session_key=session_key,
        source_path=str(path),
        session_id=path.stem,
        agent="claude",
        mtime_ns=mtime_ns,
        size_bytes=size_bytes,
    )
    raw_parents: dict[str, str | None] = {}
    pending_tools: dict[str, ParsedToolCall] = {}
    timestamps: list[str] = []

    for line_no, rec in _iter_jsonl_with_lines(path):
        entry_id = _str_or_none(rec.get("uuid"))
        parent_id = _str_or_none(rec.get("parentUuid"))
        if entry_id:
            raw_parents[entry_id] = parent_id
        if sid := _str_or_none(rec.get("sessionId")):
            session.session_id = sid
        if not session.cwd and (cwd := _str_or_none(rec.get("cwd"))):
            session.cwd = cwd
        if not session.git_branch and (branch := _str_or_none(rec.get("gitBranch"))):
            session.git_branch = branch

        rec_ts = normalize_timestamp(rec.get("timestamp"))
        if rec_ts:
            timestamps.append(rec_ts)

        _handle_claude_record(
            session, pending_tools, rec, line_no=line_no, entry_id=entry_id, parent_id=parent_id, timestamp=rec_ts
        )

    _resolve_kept_parents(session.messages, raw_parents)
    session.project = _derive_project(session.cwd, "claude", path)
    _finalize_timestamps(session, timestamps, mtime_ns)
    return session


def _flatten_codex_text(value: Any) -> str:
    if isinstance(value, str):
        return _clean_text(value)
    if isinstance(value, list):
        return "\n".join(part for item in value if (part := _flatten_codex_text(item)))
    if not isinstance(value, dict):
        return ""
    if value.get("type") in ("text", "input_text", "output_text") and isinstance(value.get("text"), str):
        return _clean_text(value["text"])
    for key in ("text", "content", "message", "body"):
        if key in value:
            return _flatten_codex_text(value[key])
    return ""


@dataclass
class _CodexState:
    active_model: str | None = None
    transcript_started: bool = False
    dropping_preamble: bool = False

    def strip_preamble(self, text: str) -> str:
        if not text or self.transcript_started:
            return text
        if ENVIRONMENT_CONTEXT_END in text:
            _, tail = text.rsplit(ENVIRONMENT_CONTEXT_END, 1)
            self.dropping_preamble = False
            return tail.strip()
        if self.dropping_preamble:
            return ""
        if any(text.lstrip().startswith(prefix) for prefix in LEADING_CODEX_PREAMBLE_PREFIXES):
            self.dropping_preamble = True
            return ""
        return text


def _handle_codex_meta(session: ParsedSession, state: _CodexState, typ: str, payload: dict[str, Any]) -> None:
    if typ == "session_meta":
        if sid := _str_or_none(payload.get("id") or payload.get("session_id")):
            session.session_id = sid
        if cwd := _str_or_none(payload.get("cwd")):
            session.cwd = cwd
        git_info = payload.get("git")
        if isinstance(git_info, dict):
            session.git_commit = _str_or_none(git_info.get("commit_hash")) or session.git_commit
            session.git_branch = _str_or_none(git_info.get("branch")) or session.git_branch
        return

    if model := _str_or_none(payload.get("model")):
        state.active_model = model
    if not session.cwd and (cwd := _str_or_none(payload.get("cwd"))):
        session.cwd = cwd


def _handle_codex_item(
    session: ParsedSession,
    pending_tools: dict[str, ParsedToolCall],
    state: _CodexState,
    obj: dict[str, Any],
    *,
    line_no: int,
    timestamp: str | None,
) -> None:
    inner_type = str(obj.get("type") or obj.get("record_type") or "").lower()
    entry_id = _str_or_none(obj.get("id"))

    if inner_type in ("function_call", "custom_tool_call"):
        if state.dropping_preamble and not state.transcript_started:
            return
        call_id = _str_or_none(obj.get("call_id") or obj.get("id"))
        tc = ParsedToolCall(
            seq=len(session.tool_calls),
            line_no=line_no,
            tool_name=str(obj.get("name") or obj.get("function") or "unknown"),
            message_entry_id=entry_id,
            tool_call_id=call_id,
            target=_extract_tool_target(obj.get("arguments") or obj.get("input") or obj.get("args")),
            timestamp=timestamp,
        )
        session.tool_calls.append(tc)
        if call_id:
            pending_tools[call_id] = tc
        return

    if inner_type in ("function_call_output", "custom_tool_call_output"):
        call_id = _str_or_none(obj.get("call_id") or obj.get("id"))
        if call_id and call_id in pending_tools:
            _record_tool_outcome(
                session,
                pending_tools,
                tool_call_id=call_id,
                tool_name="tool",
                line_no=line_no,
                entry_id=entry_id,
                is_error=bool(obj.get("error") or obj.get("is_error") or obj.get("isError")),
                result_content=obj.get("output") or obj.get("content") or obj.get("result"),
                timestamp=timestamp,
            )
        return

    role = str(obj.get("role") or "").lower()
    if role not in ("user", "assistant"):
        return

    text = _flatten_codex_text(obj.get("content"))
    if role == "user":
        text = state.strip_preamble(text)
    elif state.dropping_preamble and not state.transcript_started:
        return

    if not text:
        return

    state.transcript_started = True
    session.messages.append(
        ParsedMessage(
            seq=len(session.messages),
            line_no=line_no,
            role=role,
            text=text,
            entry_id=entry_id,
            timestamp=timestamp,
            provider="openai" if role == "assistant" else None,
            model=state.active_model if role == "assistant" else None,
        )
    )


def _parse_codex(path: Path, session_key: str, mtime_ns: int, size_bytes: int) -> ParsedSession:
    session = ParsedSession(
        session_key=session_key,
        source_path=str(path),
        session_id=path.stem,
        agent="codex",
        mtime_ns=mtime_ns,
        size_bytes=size_bytes,
    )
    pending_tools: dict[str, ParsedToolCall] = {}
    timestamps: list[str] = []
    state = _CodexState()

    for line_no, rec in _iter_jsonl_with_lines(path):
        rec_ts = normalize_timestamp(rec.get("timestamp"))
        if rec_ts:
            timestamps.append(rec_ts)

        typ = str(rec.get("type") or rec.get("record_type") or "").lower()
        payload = rec.get("payload") if isinstance(rec.get("payload"), dict) else {}
        if typ in ("session_meta", "turn_context"):
            _handle_codex_meta(session, state, typ, payload)
            continue

        obj = payload if typ == "response_item" and payload else rec
        _handle_codex_item(session, pending_tools, state, obj, line_no=line_no, timestamp=rec_ts)

    session.project = _derive_project(session.cwd, "codex", path)
    _finalize_timestamps(session, timestamps, mtime_ns)
    return session


def _extract_agy_user_text(content: Any) -> str:
    if not isinstance(content, str):
        return ""
    match = AGY_USER_REQUEST_RE.search(content)
    if match:
        return _clean_text(match.group(1))
    return _clean_text(AGY_USER_REQUEST_OPEN_RE.sub("", content))


def _handle_agy_planner(
    session: ParsedSession,
    pending_tools: deque[ParsedToolCall],
    rec: dict[str, Any],
    *,
    line_no: int,
    entry_id: str | None,
    timestamp: str | None,
) -> None:
    tool_calls = rec.get("tool_calls")
    if isinstance(tool_calls, list):
        for tool_call in tool_calls:
            if not isinstance(tool_call, dict):
                continue
            tc = ParsedToolCall(
                seq=len(session.tool_calls),
                line_no=line_no,
                tool_name=str(tool_call.get("name") or "tool"),
                message_entry_id=entry_id,
                target=_extract_tool_target(tool_call.get("args")),
                timestamp=timestamp,
            )
            session.tool_calls.append(tc)
            pending_tools.append(tc)

    raw_content = rec.get("content")
    text = _clean_text(raw_content) if isinstance(raw_content, str) else ""
    has_usage = any(rec.get(k) is not None for k in ("input_tokens", "output_tokens", "cache_read_tokens"))
    has_tools = isinstance(tool_calls, list) and len(tool_calls) > 0
    if not text and not has_tools and not has_usage:
        return

    session.messages.append(
        ParsedMessage(
            seq=len(session.messages),
            line_no=line_no,
            role="assistant",
            text=text,
            entry_id=entry_id,
            timestamp=timestamp,
            provider="antigravity",
            model=_str_or_none(rec.get("model")),
            input_tokens=_as_int(rec.get("input_tokens")),
            output_tokens=_as_int(rec.get("output_tokens")),
            cache_read_tokens=_as_int(rec.get("cache_read_tokens")),
        )
    )


def _handle_agy_generic(pending_tools: deque[ParsedToolCall], rec: dict[str, Any]) -> None:
    if not pending_tools:
        return
    tc = pending_tools.popleft()
    error_text = rec.get("error")
    raw_content = rec.get("content")
    is_error = bool(error_text) or rec.get("status") in AGY_ERROR_STATUSES
    tc.is_error = is_error
    tc.result_bytes = _content_byte_length(raw_content) + _content_byte_length(error_text)
    if is_error:
        combined = "\n".join(
            part.strip() for part in (error_text, raw_content) if isinstance(part, str) and part.strip()
        )
        tc.error_excerpt = _bounded_excerpt(combined)


def _parse_agy(path: Path, session_key: str, mtime_ns: int, size_bytes: int) -> ParsedSession:
    conv_id = path.parents[2].name if len(path.parents) >= 3 else path.stem
    session = ParsedSession(
        session_key=session_key,
        source_path=str(path),
        session_id=conv_id,
        agent="agy",
        mtime_ns=mtime_ns,
        size_bytes=size_bytes,
    )
    pending_tools: deque[ParsedToolCall] = deque()
    timestamps: list[str] = []

    for line_no, rec in _iter_jsonl_with_lines(path):
        rec_ts = normalize_timestamp(rec.get("created_at") or rec.get("timestamp"))
        if rec_ts:
            timestamps.append(rec_ts)

        step_index = rec.get("step_index")
        entry_id = str(step_index) if step_index is not None else None
        rtype = rec.get("type")

        if rtype == "USER_INPUT":
            text = _extract_agy_user_text(rec.get("content"))
            if text:
                session.messages.append(
                    ParsedMessage(
                        seq=len(session.messages),
                        line_no=line_no,
                        role="user",
                        text=text,
                        entry_id=entry_id,
                        timestamp=rec_ts,
                    )
                )
        elif rtype == "PLANNER_RESPONSE":
            _handle_agy_planner(session, pending_tools, rec, line_no=line_no, entry_id=entry_id, timestamp=rec_ts)
        elif rtype == "GENERIC":
            _handle_agy_generic(pending_tools, rec)

    session.project = _derive_project(session.cwd, "agy", path)
    _finalize_timestamps(session, timestamps, mtime_ns)
    return session


PARSERS = {
    "pi": _parse_pi,
    "claude": _parse_claude,
    "codex": _parse_codex,
    "agy": _parse_agy,
}


def should_skip_file(agent: str, rel_posix: str) -> bool:
    """Exclude Claude auto-compaction subagents and non-full agy transcripts"""
    if "/subagents/agent-acompact-" in f"/{rel_posix}":
        return True
    if agent == "agy":
        return not rel_posix.endswith("/.system_generated/logs/transcript_full.jsonl")
    return False


def parse_session_file(
    agent: str,
    path: Path,
    session_key: str,
    mtime_ns: int,
    size_bytes: int,
) -> ParsedSession:
    """
    Parse one session JSONL file into normalized session, message, and tool-call rows

    Args:
        agent (str): One of 'pi', 'claude', 'codex', or 'agy'
        path (Path): Absolute path to the JSONL file
        session_key (str): Stable unique key for the session
        mtime_ns (int): File modification timestamp in nanoseconds
        size_bytes (int): File size in bytes

    Returns:
        ParsedSession containing extracted metadata, messages, and tool calls
    """
    parser = PARSERS.get(agent)
    if parser is None:
        raise ValueError(f"Unsupported session agent format: {agent}")
    return parser(path, session_key, mtime_ns, size_bytes)

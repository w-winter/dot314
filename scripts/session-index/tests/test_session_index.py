"""End-to-end tests for session-index CLI, incremental sync, FTS5 search, and DuckDB ATTACH"""

from __future__ import annotations

import json
import sqlite3
import subprocess
import time
from pathlib import Path

import duckdb

CLI_PATH = Path(__file__).resolve().parents[1] / "session-index"


def _write_jsonl(path: Path, records: list[dict[str, object]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as handle:
        for record in records:
            handle.write(json.dumps(record) + "\n")


def _build_fixture_corpus(base: Path) -> dict[str, Path]:
    pi_root = base / "pi"
    claude_root = base / "claude"
    codex_root = base / "codex"
    agy_root = base / "agy"

    huge_tool_output = "RAW_TOOL_BLOB_SECRET_TOKEN " + ("x" * 100_000)
    pi_file = pi_root / "--Users-ww-alpha--" / "2026-12-01T10-00-00-000Z_pi-sess-1.jsonl"
    _write_jsonl(
        pi_file,
        [
            {
                "type": "session",
                "id": "pi-sess-1",
                "cwd": "/Users/ww/alpha",
                "timestamp": "2026-12-01T10:00:00.000Z",
                "parentSession": "/Users/ww/.pi/agent/sessions/parent-0.jsonl",
            },
            {
                "type": "message",
                "id": "u1",
                "parentId": None,
                "timestamp": "2026-12-01T10:00:01.000Z",
                "message": {
                    "role": "user",
                    "timestamp": 1796119201000,
                    "content": [{"type": "text", "text": "Fix rp_exec when apply_edits hits search block not found"}],
                },
            },
            {
                "type": "message",
                "id": "a1",
                "parentId": "u1",
                "timestamp": "2026-12-01T10:00:05.000Z",
                "message": {
                    "role": "assistant",
                    "provider": "anthropic",
                    "model": "claude-opus-4-6",
                    "stopReason": "toolUse",
                    "usage": {
                        "input": 1000,
                        "output": 200,
                        "cacheRead": 500,
                        "cost": {"total": 0.042},
                    },
                    "content": [
                        {"type": "thinking", "thinking": "INTERNAL_THINKING_ONLY_TOKEN"},
                        {"type": "text", "text": "Inspecting the rp_exec failure in alpha."},
                        {
                            "type": "toolCall",
                            "id": "tc1",
                            "name": "rp_exec",
                            "arguments": {"path": "src/editor.ts", "command": "apply_edits"},
                        },
                        {
                            "type": "toolCall",
                            "id": "tc2",
                            "name": "read",
                            "arguments": {"path": "src/big.log"},
                        },
                    ],
                },
            },
            {
                "type": "message",
                "id": "tr1",
                "parentId": "a1",
                "timestamp": "2026-12-01T10:00:06.000Z",
                "message": {
                    "role": "toolResult",
                    "toolCallId": "tc1",
                    "toolName": "rp_exec",
                    "isError": True,
                    "content": [{"type": "text", "text": "search block not found: " + ("E" * 900)}],
                },
            },
            {
                "type": "message",
                "id": "tr2",
                "parentId": "tr1",
                "timestamp": "2026-12-01T10:00:07.000Z",
                "message": {
                    "role": "toolResult",
                    "toolCallId": "tc2",
                    "toolName": "read",
                    "isError": False,
                    "content": [{"type": "text", "text": huge_tool_output}],
                },
            },
            {
                "type": "message",
                "id": "a_branch_side",
                "parentId": "u1",
                "timestamp": "2026-12-01T10:01:00.000Z",
                "message": {
                    "role": "assistant",
                    "provider": "anthropic",
                    "model": "claude-opus-4-6",
                    "stopReason": "stop",
                    "content": [{"type": "text", "text": "SIBLING_BRANCH_ONLY_MARKER exploring side quest"}],
                },
            },
            {
                "type": "message",
                "id": "a_tool_only",
                "parentId": "tr2",
                "timestamp": "2026-12-01T10:01:30.000Z",
                "message": {
                    "role": "assistant",
                    "provider": "anthropic",
                    "model": "claude-opus-4-6",
                    "stopReason": "toolUse",
                    "usage": {
                        "input": 2500,
                        "output": 300,
                        "cacheRead": 1000,
                        "cost": {"total": 0.125},
                    },
                    "content": [
                        {
                            "type": "toolCall",
                            "id": "tc_silent",
                            "name": "bash",
                            "arguments": {"command": "git status"},
                        }
                    ],
                },
            },
            {
                "type": "message",
                "id": "tr_silent",
                "parentId": "a_tool_only",
                "timestamp": "2026-12-01T10:01:35.000Z",
                "message": {
                    "role": "toolResult",
                    "toolCallId": "tc_silent",
                    "toolName": "bash",
                    "isError": False,
                    "content": [{"type": "text", "text": "clean"}],
                },
            },
            {
                "type": "branch_summary",
                "id": "bs1",
                "parentId": "tr_silent",
                "timestamp": "2026-12-01T10:02:00.000Z",
                "summary": "Completed patch subtask and returned to clean seed context",
            },
            {
                "type": "compaction",
                "id": "cmp1",
                "parentId": "bs1",
                "timestamp": "2026-12-01T10:03:00.000Z",
                "summary": "Compacted prior editor investigation",
            },
            {
                "type": "message",
                "id": "a2",
                "parentId": "cmp1",
                "timestamp": "2026-12-01T10:04:00.000Z",
                "message": {
                    "role": "assistant",
                    "provider": "anthropic",
                    "model": "claude-opus-4-6",
                    "stopReason": "stop",
                    "content": [{"type": "text", "text": "MAIN_BRANCH_FINAL_MARKER patch verified."}],
                },
            },
            {
                "type": "message",
                "id": "u_skill",
                "parentId": "a2",
                "timestamp": "2026-12-01T10:05:00.000Z",
                "message": {
                    "role": "user",
                    "content": [
                        {
                            "type": "text",
                            "text": (
                                '<skill name="rp-review" location="/tmp/SKILL.md">\n'
                                + ("SKILL_BODY_PADDING " * 200)
                                + "\n</skill>\n\nReview the staged diff carefully"
                            ),
                        }
                    ],
                },
            },
        ],
    )

    claude_file = claude_root / "-Users-ww-beta" / "claude-sess-1.jsonl"
    _write_jsonl(
        claude_file,
        [
            {
                "type": "user",
                "uuid": "cu0",
                "parentUuid": None,
                "sessionId": "claude-sess-1",
                "cwd": "/Users/ww/beta",
                "gitBranch": "feat/auth-pkce",
                "timestamp": "2026-12-05T12:00:00.000Z",
                "message": {"role": "user", "content": "Caveat: system noise that must be skipped"},
            },
            {
                "type": "user",
                "uuid": "cu1",
                "parentUuid": "cu0",
                "sessionId": "claude-sess-1",
                "cwd": "/Users/ww/beta",
                "gitBranch": "feat/auth-pkce",
                "timestamp": "2026-12-05T12:00:05.000Z",
                "message": {"role": "user", "content": "Debug git rebase conflict in beta oauth callback"},
            },
            {
                "type": "assistant",
                "uuid": "ca1",
                "parentUuid": "cu1",
                "sessionId": "claude-sess-1",
                "cwd": "/Users/ww/beta",
                "gitBranch": "feat/auth-pkce",
                "timestamp": "2026-12-05T12:00:10.000Z",
                "message": {
                    "role": "assistant",
                    "model": "claude-sonnet-4-5",
                    "usage": {"input_tokens": 800, "output_tokens": 150, "cache_read_input_tokens": 200},
                    "content": [
                        {"type": "text", "text": "I used rp and then exec separately, not the tool."},
                        {"type": "tool_use", "id": "tu1", "name": "Bash", "input": {"command": "git status"}},
                    ],
                },
            },
            {
                "type": "user",
                "uuid": "cu2",
                "parentUuid": "ca1",
                "sessionId": "claude-sess-1",
                "cwd": "/Users/ww/beta",
                "gitBranch": "feat/auth-pkce",
                "timestamp": "2026-12-05T12:00:12.000Z",
                "message": {
                    "role": "user",
                    "content": [
                        {"type": "tool_result", "tool_use_id": "tu1", "is_error": False, "content": "On branch feat"}
                    ],
                },
            },
        ],
    )

    claude_subagent = claude_root / "-Users-ww-beta" / "subagents" / "agent-sub1.jsonl"
    _write_jsonl(
        claude_subagent,
        [
            {
                "type": "user",
                "uuid": "csu0",
                "parentUuid": None,
                "sessionId": "claude-sess-1",
                "cwd": "/Users/ww/beta",
                "timestamp": "2026-12-05T12:09:59.000Z",
                "message": {
                    "role": "user",
                    "content": "<local-command-caveat>Caveat: local command noise</local-command-caveat>",
                },
            },
            {
                "type": "user",
                "uuid": "csu1",
                "parentUuid": "csu0",
                "sessionId": "claude-sess-1",
                "cwd": "/Users/ww/beta",
                "timestamp": "2026-12-05T12:10:00.000Z",
                "message": {"role": "user", "content": "Subagent task sharing parent sessionId"},
            },
            {
                "type": "assistant",
                "uuid": "csa1",
                "parentUuid": "csu1",
                "sessionId": "claude-sess-1",
                "cwd": "/Users/ww/beta",
                "timestamp": "2026-12-05T12:10:05.000Z",
                "message": {
                    "role": "assistant",
                    "model": "claude-sonnet-4-5",
                    "usage": {"input_tokens": 400, "output_tokens": 50},
                    "content": [
                        {"type": "tool_use", "id": "tu_sub", "name": "Read", "input": {"file_path": "a.py"}}
                    ],
                },
            },
        ],
    )

    claude_compact = claude_root / "-Users-ww-beta" / "subagents" / "agent-acompact-skipme.jsonl"
    _write_jsonl(
        claude_compact,
        [
            {
                "type": "user",
                "uuid": "skip1",
                "sessionId": "skip-compact",
                "timestamp": "2026-12-05T12:05:00.000Z",
                "message": {"role": "user", "content": "SKIPPED_COMPACT_SUBAGENT_TOKEN"},
            }
        ],
    )

    codex_file = codex_root / "2026" / "12" / "08" / "rollout-codex-1.jsonl"
    _write_jsonl(
        codex_file,
        [
            {
                "type": "session_meta",
                "timestamp": "2026-12-08T08:00:00.000Z",
                "payload": {
                    "id": "codex-sess-1",
                    "cwd": "/Users/ww/gamma",
                    "git": {"commit_hash": "deadbeef1234", "branch": "main"},
                },
            },
            {
                "type": "turn_context",
                "timestamp": "2026-12-08T08:00:01.000Z",
                "payload": {"model": "gpt-6.1-sol", "cwd": "/Users/ww/gamma"},
            },
            {
                "type": "response_item",
                "timestamp": "2026-12-08T08:00:02.000Z",
                "payload": {
                    "type": "message",
                    "id": "cx-u1",
                    "role": "user",
                    "content": [
                        {
                            "type": "input_text",
                            "text": (
                                "# AGENTS.md instructions\nPREAMBLE_NOISE_TOKEN\n</environment_context>\n\n"
                                "Benchmark duckdb_fts_query latency on gamma"
                            ),
                        }
                    ],
                },
            },
            {
                "type": "response_item",
                "timestamp": "2026-12-08T08:00:04.000Z",
                "payload": {
                    "type": "function_call",
                    "call_id": "fc1",
                    "name": "exec_command",
                    "arguments": json.dumps({"cmd": "pytest -q"}),
                },
            },
            {
                "type": "response_item",
                "timestamp": "2026-12-08T08:00:05.000Z",
                "payload": {
                    "type": "function_call_output",
                    "call_id": "fc1",
                    "output": "1 failed",
                    "is_error": True,
                },
            },
            {
                "type": "response_item",
                "timestamp": "2026-12-08T08:00:06.000Z",
                "payload": {
                    "type": "message",
                    "id": "cx-a1",
                    "role": "assistant",
                    "content": [{"type": "output_text", "text": "Measured duckdb_fts_query at 12ms."}],
                },
            },
        ],
    )

    agy_conv = agy_root / "conv-agy-1" / ".system_generated" / "logs"
    agy_full = agy_conv / "transcript_full.jsonl"
    _write_jsonl(
        agy_full,
        [
            {
                "type": "USER_INPUT",
                "step_index": 0,
                "created_at": "2026-12-10T09:00:00.000Z",
                "content": "<USER_REQUEST>\nEvaluate prompt_eval_rubric on neon\n</USER_REQUEST>\n<META>ignore</META>",
            },
            {
                "type": "PLANNER_RESPONSE",
                "step_index": 1,
                "created_at": "2026-12-10T09:00:05.000Z",
                "model": "gemini-4-neon",
                "input_tokens": 600,
                "output_tokens": 120,
                "cache_read_tokens": 300,
                "content": "Running prompt_eval_rubric verification.",
                "tool_calls": [{"name": "run_command", "args": {"CommandLine": "uv run pytest"}}],
            },
            {
                "type": "GENERIC",
                "step_index": 2,
                "created_at": "2026-12-10T09:00:06.000Z",
                "status": "DONE",
                "content": "passed",
            },
        ],
    )
    _write_jsonl(
        agy_conv / "transcript.jsonl",
        [{"type": "USER_INPUT", "step_index": 0, "content": "DUPLICATE_AGY_COMPACT_TOKEN"}],
    )

    return {
        "pi_root": pi_root,
        "claude_root": claude_root,
        "codex_root": codex_root,
        "agy_root": agy_root,
        "pi_file": pi_file,
        "claude_file": claude_file,
        "codex_file": codex_file,
        "agy_full": agy_full,
    }


def _run_cli(
    args: list[str],
    *,
    db_path: Path,
    roots: dict[str, Path],
) -> subprocess.CompletedProcess[str]:
    root_flags = [
        "--root",
        f"pi={roots['pi_root']}",
        "--root",
        f"claude={roots['claude_root']}",
        "--root",
        f"codex={roots['codex_root']}",
        "--root",
        f"agy={roots['agy_root']}",
    ]
    cmd = [str(CLI_PATH), *args, "--db", str(db_path), *root_flags]
    return subprocess.run(cmd, capture_output=True, text=True, check=False)


def test_session_index_e2e_sync_search_context_and_duckdb(tmp_path: Path) -> None:
    """Verify full lifecycle across all 4 formats, FTS5 search, incremental updates, and DuckDB ATTACH"""
    roots = _build_fixture_corpus(tmp_path / "corpus")
    db_path = tmp_path / "sessions.sqlite"

    # Initial sync ingests all 5 valid sessions (4 roots + 1 Claude non-compact subagent) and skips excluded files
    sync_1 = _run_cli(["sync", "--json"], db_path=db_path, roots=roots)
    assert sync_1.returncode == 0, sync_1.stderr
    sync_1_data = json.loads(sync_1.stdout)
    assert sync_1_data["indexed"] == 5
    assert sync_1_data["unchanged"] == 0
    assert sync_1_data["failed"] == 0

    # Excluded compact subagent, agy non-full transcript, Codex preamble, thinking, and raw tool output are absent
    for forbidden in (
        "SKIPPED_COMPACT_SUBAGENT_TOKEN",
        "DUPLICATE_AGY_COMPACT_TOKEN",
        "PREAMBLE_NOISE_TOKEN",
        "INTERNAL_THINKING_ONLY_TOKEN",
        "RAW_TOOL_BLOB_SECRET_TOKEN",
    ):
        res = _run_cli(["search", forbidden, "--no-sync", "--json"], db_path=db_path, roots=roots)
        assert res.returncode == 0, res.stderr
        assert json.loads(res.stdout)["results"] == []

    # Underscore identifiers match exact adjacent tokens without matching separated words
    rp_res = _run_cli(["search", "rp_exec", "--no-sync", "--json"], db_path=db_path, roots=roots)
    assert rp_res.returncode == 0, rp_res.stderr
    rp_hits = json.loads(rp_res.stdout)["results"]
    assert len(rp_hits) == 1
    assert rp_hits[0]["session_id"] == "pi-sess-1"

    # Exact phrase, negation, and parenthesized OR group queries work as expected
    phrase_res = _run_cli(
        ["search", '"search block not found" -oauth', "--no-sync", "--json"],
        db_path=db_path,
        roots=roots,
    )
    assert phrase_res.returncode == 0, phrase_res.stderr
    assert len(json.loads(phrase_res.stdout)["results"]) == 1

    group_res = _run_cli(
        ["search", "(oauth OR pkce) (rebase OR conflict)", "--no-sync", "--json"],
        db_path=db_path,
        roots=roots,
    )
    assert group_res.returncode == 0, group_res.stderr
    group_hits = json.loads(group_res.stdout)["results"]
    assert len(group_hits) == 1
    assert group_hits[0]["session_id"] == "claude-sess-1"

    # Structured filters isolate role, agent, project, model, date, tool, and error status
    role_res = _run_cli(
        ["search", "rp_exec", "--role", "assistant", "--no-sync", "--messages", "--json"],
        db_path=db_path,
        roots=roots,
    )
    assert role_res.returncode == 0, role_res.stderr
    role_hits = json.loads(role_res.stdout)["results"]
    assert len(role_hits) == 1
    assert role_hits[0]["role"] == "assistant"

    codex_res = _run_cli(
        [
            "search",
            "duckdb_fts_query",
            "--agent",
            "codex",
            "--project",
            "gamma",
            "--since",
            "2026-12-07",
            "--has-errors",
            "--no-sync",
            "--json",
        ],
        db_path=db_path,
        roots=roots,
    )
    assert codex_res.returncode == 0, codex_res.stderr
    codex_hits = json.loads(codex_res.stdout)["results"]
    assert len(codex_hits) == 1
    assert codex_hits[0]["git_commit"] == "deadbeef1234"

    agy_res = _run_cli(
        ["search", "prompt_eval_rubric", "--agent", "agy", "--model", "neon", "--no-sync", "--json"],
        db_path=db_path,
        roots=roots,
    )
    assert agy_res.returncode == 0, agy_res.stderr
    assert len(json.loads(agy_res.stdout)["results"]) == 1

    # Tool-call storage keeps result_bytes accurate and bounds error_excerpt without storing raw blobs
    with sqlite3.connect(db_path) as con:
        tool_rows = con.execute(
            "SELECT tool_name, is_error, result_bytes, length(error_excerpt) "
            "FROM tool_calls ORDER BY tool_name"
        ).fetchall()
        by_name = {row[0]: row for row in tool_rows}
        assert by_name["read"][1] == 0
        assert by_name["read"][2] > 100_000
        assert by_name["read"][3] is None
        assert by_name["rp_exec"][1] == 1
        assert by_name["rp_exec"][3] <= 500
        assert db_path.stat().st_size < 500_000

    # Branch context inspection walks parent_id lineage and excludes unrelated sibling branches
    main_hit = _run_cli(
        ["search", "MAIN_BRANCH_FINAL_MARKER", "--no-sync", "--messages", "--json"],
        db_path=db_path,
        roots=roots,
    )
    assert main_hit.returncode == 0, main_hit.stderr
    hit_row = json.loads(main_hit.stdout)["results"][0]
    ctx_res = _run_cli(
        [
            "context",
            hit_row["session_key"],
            "--seq",
            str(hit_row["seq"]),
            "--branch",
            "--json",
        ],
        db_path=db_path,
        roots=roots,
    )
    assert ctx_res.returncode == 0, ctx_res.stderr
    branch_texts = [m["text"] for m in json.loads(ctx_res.stdout)["messages"]]
    assert any("MAIN_BRANCH_FINAL_MARKER" in t for t in branch_texts)
    assert any("Completed patch subtask" in t for t in branch_texts)
    assert all("SIBLING_BRANCH_ONLY_MARKER" not in t for t in branch_texts)

    # Tool-only assistant turns retain usage/cost in messages without breaking FTS5 or tool_calls joins
    with sqlite3.connect(db_path) as con:
        pi_cost, pi_in = con.execute(
            "SELECT round(sum(coalesce(cost_usd, 0)), 4), sum(coalesce(input_tokens, 0)) "
            "FROM messages WHERE session_key LIKE 'pi/%' AND role = 'assistant'"
        ).fetchone()
        assert pi_cost == 0.167
        assert pi_in == 3500
        claude_sub_in = con.execute(
            "SELECT sum(coalesce(input_tokens, 0)) FROM messages "
            "WHERE session_key LIKE 'claude/%agent-sub1.jsonl' AND role = 'assistant'"
        ).fetchone()[0]
        assert claude_sub_in == 400

    # Ambiguous session_id fails fast with a clear error instead of silently picking a subagent
    ambig_res = _run_cli(["context", "claude-sess-1", "--json"], db_path=db_path, roots=roots)
    assert ambig_res.returncode != 0
    assert "Ambiguous" in ambig_res.stderr

    # Exact session_key resolves unambiguously even when session_id is shared
    exact_claude_res = _run_cli(
        ["context", "claude/-Users-ww-beta/claude-sess-1.jsonl", "--json"],
        db_path=db_path,
        roots=roots,
    )
    assert exact_claude_res.returncode == 0, exact_claude_res.stderr
    assert exact_claude_res.stdout and "oauth callback" in exact_claude_res.stdout

    # List command browses sessions by recency with structured filters and first-prompt previews
    list_res = _run_cli(
        ["list", "--project", "beta", "--agent", "claude", "--no-sync", "--json"],
        db_path=db_path,
        roots=roots,
    )
    assert list_res.returncode == 0, list_res.stderr
    list_rows = json.loads(list_res.stdout)["results"]
    assert len(list_rows) == 2
    assert list_rows[0]["ended_at"] >= list_rows[1]["ended_at"]
    assert "Subagent task" in list_rows[0]["first_user_preview"]

    list_err_res = _run_cli(["list", "--has-errors", "--no-sync", "--files"], db_path=db_path, roots=roots)
    assert list_err_res.returncode == 0, list_err_res.stderr
    assert len(list_err_res.stdout.strip().splitlines()) == 2

    # Context hides empty tool-only turns by default, supports --include-empty, and filters by --role
    default_branch = _run_cli(
        ["context", hit_row["session_key"], "--seq", str(hit_row["seq"]), "--branch", "--json"],
        db_path=db_path,
        roots=roots,
    )
    assert default_branch.returncode == 0, default_branch.stderr
    default_msgs = json.loads(default_branch.stdout)["messages"]
    assert all(m["text"] for m in default_msgs)
    assert any("Fix rp_exec" in m["text"] for m in default_msgs)

    with_empty_branch = _run_cli(
        [
            "context",
            hit_row["session_key"],
            "--seq",
            str(hit_row["seq"]),
            "--branch",
            "--include-empty",
            "--json",
        ],
        db_path=db_path,
        roots=roots,
    )
    assert with_empty_branch.returncode == 0, with_empty_branch.stderr
    assert any(m["entry_id"] == "a_tool_only" for m in json.loads(with_empty_branch.stdout)["messages"])

    user_only_ctx = _run_cli(
        ["context", hit_row["session_key"], "--role", "user", "--max-chars", "80", "--json"],
        db_path=db_path,
        roots=roots,
    )
    assert user_only_ctx.returncode == 0, user_only_ctx.stderr
    user_only_msgs = json.loads(user_only_ctx.stdout)["messages"]
    assert len(user_only_msgs) == 2
    assert all(m["role"] == "user" for m in user_only_msgs)
    assert "[skill: rp-review]" in user_only_msgs[1]["text"]
    assert "Review the staged diff" in user_only_msgs[1]["text"]
    assert len(user_only_msgs[1]["text"]) <= 110

    capped_ctx = _run_cli(
        ["context", hit_row["session_key"], "--seq", "0", "--window", "50", "--role", "user", "-n", "1", "--json"],
        db_path=db_path,
        roots=roots,
    )
    assert capped_ctx.returncode == 0, capped_ctx.stderr
    assert len(json.loads(capped_ctx.stdout)["messages"]) == 1

    # Branch context inspection from a fork seed reports alternative sibling branch_points explicitly
    seed_ctx = _run_cli(
        ["context", hit_row["session_key"], "--seq", "0", "--branch", "--json"],
        db_path=db_path,
        roots=roots,
    )
    assert seed_ctx.returncode == 0, seed_ctx.stderr
    seed_payload = json.loads(seed_ctx.stdout)
    assert len(seed_payload["branch_points"]) == 1
    other_ids = [b["entry_id"] for b in seed_payload["branch_points"][0]["other_branches"]]
    assert "a1" in other_ids or "a_branch_side" in other_ids

    # Second sync with unchanged files performs zero re-indexing
    sync_2 = _run_cli(["sync", "--json"], db_path=db_path, roots=roots)
    assert sync_2.returncode == 0, sync_2.stderr
    sync_2_data = json.loads(sync_2.stdout)
    assert sync_2_data["indexed"] == 0
    assert sync_2_data["unchanged"] == 5

    # Appending to a session is picked up automatically on search and updates FTS cleanly
    time.sleep(0.02)
    with roots["pi_file"].open("a", encoding="utf-8") as handle:
        handle.write(
            json.dumps(
                {
                    "type": "message",
                    "id": "u_append",
                    "parentId": "a2",
                    "timestamp": "2026-12-01T10:10:00.000Z",
                    "message": {
                        "role": "user",
                        "content": [{"type": "text", "text": "APPENDED_LIVE_TURN_MARKER works immediately"}],
                    },
                }
            )
            + "\n"
        )
    live_res = _run_cli(["search", "APPENDED_LIVE_TURN_MARKER", "--json"], db_path=db_path, roots=roots)
    assert live_res.returncode == 0, live_res.stderr
    assert len(json.loads(live_res.stdout)["results"]) == 1

    # Deleting a session removes its rows and leaves zero ghost hits in messages_fts
    roots["claude_file"].unlink()
    sync_3 = _run_cli(["sync", "--json"], db_path=db_path, roots=roots)
    assert sync_3.returncode == 0, sync_3.stderr
    assert json.loads(sync_3.stdout)["removed"] == 1
    ghost_res = _run_cli(["search", "oauth", "--no-sync", "--json"], db_path=db_path, roots=roots)
    assert ghost_res.returncode == 0, ghost_res.stderr
    assert json.loads(ghost_res.stdout)["results"] == []

    # SQLite FTS5 integrity check passes after inserts, updates, and deletes
    with sqlite3.connect(db_path) as con:
        con.execute("INSERT INTO messages_fts(messages_fts) VALUES('integrity-check')")
        integrity = con.execute("PRAGMA integrity_check").fetchone()[0]
        assert integrity == "ok"

    # DuckDB ATTACH READ_ONLY succeeds concurrently while SQLite holds an active WAL write transaction
    writer = sqlite3.connect(db_path)
    try:
        writer.execute("BEGIN IMMEDIATE")
        writer.execute("UPDATE sessions SET project = 'alpha-in-flight' WHERE session_id = 'pi-sess-1'")

        duck = duckdb.connect(":memory:")
        try:
            duck.execute("INSTALL sqlite; LOAD sqlite;")
            duck.execute(f"ATTACH '{db_path}' AS s (TYPE sqlite, READ_ONLY)")
            summary = duck.execute(
                "SELECT agent, count(*) AS sessions, sum(tool_error_count) AS errors "
                "FROM s.sessions GROUP BY agent ORDER BY agent"
            ).fetchall()
            assert summary == [("agy", 1, 0), ("claude", 1, 0), ("codex", 1, 1), ("pi", 1, 1)]
        finally:
            duck.close()
        writer.rollback()
    finally:
        writer.close()


def test_concurrent_search_auto_sync_does_not_collide(tmp_path: Path) -> None:
    """Verify two concurrent processes discovering the same new session file both succeed"""
    pi_root = tmp_path / "pi"
    db_path = tmp_path / "sessions.sqlite"
    roots = {
        "pi_root": pi_root,
        "claude_root": tmp_path / "claude",
        "codex_root": tmp_path / "codex",
        "agy_root": tmp_path / "agy",
    }
    pi_root.mkdir(parents=True)

    # Seed empty database first
    init_res = _run_cli(["sync", "--json"], db_path=db_path, roots=roots)
    assert init_res.returncode == 0, init_res.stderr

    # Write a new file large enough that both processes overlap during parse + insert
    new_file = pi_root / "--Users-ww-race--" / "race-sess.jsonl"
    records: list[dict[str, object]] = [
        {"type": "session", "id": "race-sess", "cwd": "/Users/ww/race", "timestamp": "2026-12-14T00:00:00.000Z"},
        {
            "type": "message",
            "id": "r1",
            "parentId": None,
            "timestamp": "2026-12-14T00:00:01.000Z",
            "message": {"role": "user", "content": [{"type": "text", "text": "CONCURRENT_RACE_TOKEN"}]},
        },
    ]
    records.extend({"type": "custom", "id": f"pad-{i}"} for i in range(4000))
    _write_jsonl(new_file, records)

    # Launch two search processes simultaneously that both trigger auto-sync on the new file
    root_flags = [
        "--db",
        str(db_path),
        "--root",
        f"pi={roots['pi_root']}",
        "--root",
        f"claude={roots['claude_root']}",
        "--root",
        f"codex={roots['codex_root']}",
        "--root",
        f"agy={roots['agy_root']}",
    ]
    cmd = [str(CLI_PATH), "search", "CONCURRENT_RACE_TOKEN", "--json", *root_flags]
    procs = [subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) for _ in range(2)]
    outputs = [proc.communicate() for proc in procs]

    for proc, (stdout, stderr) in zip(procs, outputs, strict=True):
        assert proc.returncode == 0, stderr
        assert len(json.loads(stdout)["results"]) == 1
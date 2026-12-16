"""Gate for "refresh with handoff": decides whether a thread may switch sessions, and checks the
handoff against the real files and Git before the agent sends it with `freshContext`.

This script never switches anything itself. Any failed check means: keep the current session.
"""

from __future__ import annotations

import argparse
import json
import os
import sqlite3
import subprocess
import sys
import uuid
from datetime import datetime
from pathlib import Path

import memory_daemon as daemon

DEFAULT_THRESHOLD = 60_000
COOLDOWN_RUNS = 2
MAX_HANDOFF_TOKENS = 4_000
LISTS = ("completed", "decisions", "open_issues", "next_actions", "constraints",
         "changed_files", "deleted_files", "memory_refs")


def settings(config: daemon.Config) -> dict:
    path = config.data / "refresh.json"
    stored = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    return {"auto": daemon.codex_option(config, "autoSessionRefresh", stored.get("auto") is True),
            "threshold": int(stored.get("threshold") or DEFAULT_THRESHOLD)}


def thread_state(config: daemon.Config, thread_id: str) -> dict:
    with daemon.t3_database(config.db) as t3:
        thread = t3.execute("select active_provider_thread_id from orchestration_v2_projection_threads "
                            "where thread_id = ? and deleted_at is null", (thread_id,)).fetchone()
        if thread is None:
            raise ValueError(f"unknown thread: {thread_id}")
        row = t3.execute("select payload_json from orchestration_v2_projection_provider_threads "
                         "where provider_thread_id = ?", (thread[0],)).fetchone()
        usage = (json.loads(row[0]).get("contextUsage") or {}) if row else {}
        if usage.get("usedTokens") is None:
            row = t3.execute(
                "select payload_json from orchestration_v2_projection_provider_turns "
                "where thread_id = ? and provider_thread_id = ? order by started_at desc limit 1",
                (thread_id, thread[0])).fetchone()
            usage = (json.loads(row[0]).get("tokenUsage") or {}) if row else {}
        pending = t3.execute("select count(*) from orchestration_v2_projection_runtime_requests "
                             "where thread_id = ? and status = 'pending'", (thread_id,)).fetchone()[0]
        runs = t3.execute("select status, payload_json from orchestration_v2_projection_runs "
                          "where thread_id = ? order by requested_at desc", (thread_id,)).fetchall()
    since_fresh = next((i for i, (_, p) in enumerate(runs) if json.loads(p).get("freshContext")), None)
    return {"context_tokens": usage.get("usedTokens"), "pending_requests": pending,
            "queued_runs": sum(status in ("queued", "preparing") for status, _ in runs),
            "runs_since_refresh": since_fresh}


def blockers(state: dict) -> list[str]:
    reasons = []
    if state["pending_requests"]:
        reasons.append("an approval or question is waiting for the user")
    if state["queued_runs"]:
        reasons.append("another message is already queued")
    return reasons


def check(config: daemon.Config, thread_id: str) -> dict:
    options, state = settings(config), thread_state(config, thread_id)
    reasons = blockers(state)
    if state["context_tokens"] is None:
        reasons.append("context size is unknown")
    elif state["context_tokens"] <= options["threshold"]:
        reasons.append("context is below the threshold")
    if state["runs_since_refresh"] is not None and state["runs_since_refresh"] < COOLDOWN_RUNS:
        reasons.append("refreshed too recently")
    return {"rotate": options["auto"] and not reasons, "auto": options["auto"],
            "threshold": options["threshold"], **state, "reasons": reasons}


def estimate_tokens(text: str) -> int:
    ascii_count = sum(c.isascii() for c in text)
    return ascii_count // 4 + (len(text) - ascii_count)


def validate(config: daemon.Config, handoff: dict) -> list[str]:
    errors = []
    if handoff.get("schema_version") != 1:
        errors.append("schema_version must be 1")
    if not isinstance(handoff.get("goal"), str) or not handoff["goal"].strip():
        errors.append("goal is required")
    for key in LISTS:
        value = handoff.get(key, [])
        if not isinstance(value, list) or not all(isinstance(v, str) for v in value):
            errors.append(f"{key} must be a list of strings")
    if not handoff.get("next_actions"):
        errors.append("next_actions needs at least one entry")
    if handoff.get("approval_required") is not False:
        errors.append("approval_required must be false (ask the user first, then refresh)")
    workspace = Path(str(handoff.get("workspace_root") or ""))
    if not workspace.is_absolute() or not workspace.is_dir():
        errors.append("workspace_root must be an existing absolute folder")
    if errors:
        return errors
    for name in handoff.get("changed_files", []):
        if not (workspace / name).resolve().is_relative_to(workspace.resolve()) or not (workspace / name).exists():
            errors.append(f"changed file does not exist: {name}")
    for name in handoff.get("deleted_files", []):
        if (workspace / name).exists():
            errors.append(f"file listed as deleted still exists: {name}")
    for name in handoff.get("memory_refs", []):
        note = config.vault / name[len("magi/"):]
        if not name.startswith("magi/") or not note.resolve().is_relative_to(config.vault.resolve()) or not note.is_file():
            errors.append(f"memory ref does not exist: {name}")
    for repository in handoff.get("repositories", []):
        path = workspace / str(repository.get("path") or ".")
        commit = str(repository.get("commit") or "")
        head = subprocess.run(["git", "-C", str(path), "rev-parse", "HEAD"],
                              capture_output=True, text=True, timeout=30)
        if head.returncode != 0:
            errors.append(f"not a Git repository: {path}")
        elif len(commit) < 7 or not head.stdout.strip().startswith(commit):
            errors.append(f"commit {commit or '(missing)'} is not HEAD of {path} ({head.stdout.strip()[:12]})")
    text = json.dumps(handoff, ensure_ascii=False)
    if daemon.redact(text)[1]:
        errors.append("handoff looks like it contains a credential")
    if estimate_tokens(text) > MAX_HANDOFF_TOKENS:
        errors.append(f"handoff is over about {MAX_HANDOFF_TOKENS} tokens; keep details in files and cite them")
    return errors


def render(handoff: dict) -> str:
    lines = ["前のセッションからの引き継ぎ（ファイルと Git は照合済み）。ここに無い経緯は推測せず、必要な分だけ"
             "ファイルか magi-library の knowledge_search で確認してから進める。", "",
             f"## 目的\n{handoff['goal'].strip()}", f"\n作業フォルダー: {handoff['workspace_root']}"]
    for repository in handoff.get("repositories", []):
        lines.append(f"Git: {repository.get('path', '.')} @ {repository['commit']}")
    for key, title in (("constraints", "守ること"), ("completed", "完了"), ("decisions", "決定事項"),
                       ("changed_files", "変更ファイル"), ("deleted_files", "削除ファイル"),
                       ("open_issues", "未解決"), ("next_actions", "次の一手"), ("memory_refs", "参照ノート")):
        if handoff.get(key):
            lines += ["", f"## {title}", *(f"- {value}" for value in handoff[key])]
    return "\n".join(lines) + "\n"


def project_of(config: daemon.Config, workspace: str) -> str:
    here = os.path.normcase(os.path.abspath(workspace))
    with daemon.index_database(config) as index:
        matches = [(len(root), key) for root, key in index.execute("select root, key from projects")
                   if here == root or here.startswith(root + os.sep)]
    return max(matches)[1] if matches else daemon.safe_name(Path(workspace).name)


def record(config: daemon.Config, thread_id: str, handoff: dict, message: str) -> Path:
    now = datetime.now()
    meta = {"type": "implementation", "project": project_of(config, handoff["workspace_root"]),
            "status": "observed", "visibility": "project", "source": thread_id, "created": daemon.now_iso()}
    header = "\n".join(f"{k}: {json.dumps(v, ensure_ascii=False)}" for k, v in meta.items())
    path = (config.vault / "20_Sessions" / f"{now:%Y-%m}" /
            f"{now:%Y%m%d-%H%M%S}-{uuid.uuid4().hex[:6]}-handoff.md")
    daemon.create_new(path, f"---\n{header}\n---\n\n# 引き継ぎ: {' '.join(handoff['goal'].split())[:60]}\n\n{message}")
    return path


def main(argv: list[str] | None = None) -> int:
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("check", "prepare", "auto"))
    parser.add_argument("value", nargs="?", help="auto: on or off")
    parser.add_argument("--thread")
    parser.add_argument("--file")
    parser.add_argument("--db")
    parser.add_argument("--vault")
    parser.add_argument("--data")
    parser.add_argument("--threshold", type=int)
    args = parser.parse_args(argv)
    config = daemon.default_config(args)
    if args.command == "auto":
        if args.value not in ("on", "off"):
            parser.error("auto needs on or off")
        config.data.mkdir(parents=True, exist_ok=True)
        stored = {**settings(config), "auto": args.value == "on"}
        if args.threshold:
            stored["threshold"] = args.threshold
        (config.data / "refresh.json").write_text(json.dumps(stored), encoding="utf-8")
        print(json.dumps(stored))
        return 0
    thread_id = args.thread or os.environ.get("T3CODE_THREAD_ID")
    if not thread_id:
        parser.error("--thread is required")
    if args.command == "check":
        print(json.dumps(check(config, thread_id), ensure_ascii=False))
        return 0
    if not args.file:
        parser.error("prepare needs --file")
    try:
        handoff = json.loads(Path(args.file).read_text(encoding="utf-8-sig"))
        errors = blockers(thread_state(config, thread_id)) + validate(config, handoff)
    except (sqlite3.Error, OSError, ValueError, AttributeError, subprocess.TimeoutExpired, daemon.SchemaError) as error:
        errors = [f"{type(error).__name__}: {error}"]
    if errors:
        print("HANDOFF_FAILED: keep the current session.\n" + "\n".join(f"- {e}" for e in errors), file=sys.stderr)
        return 1
    message = render(handoff)
    record(config, thread_id, handoff, message)
    print(message, end="")
    return 0


if __name__ == "__main__":
    sys.exit(main())

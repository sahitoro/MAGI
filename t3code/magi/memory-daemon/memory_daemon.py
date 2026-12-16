"""MAGI memory daemon: collects finished T3 turns, files submitted knowledge, indexes the vault.

No LLM and no network. The T3 database is opened read-only. Notes are only ever created: an
existing file in the vault is never rewritten, moved or deleted.
"""

from __future__ import annotations

import argparse
import contextlib
import hashlib
import json
import os
import re
import sqlite3
import sys
import time
import unicodedata
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path

TYPES = {"research", "decision", "experiment", "troubleshooting", "implementation",
         "skill", "preference", "hypothesis"}
STATUSES = {"proposed", "observed", "verified", "disputed", "superseded"}
VISIBILITIES = {"private", "project", "shared"}
OPERATIONS = {"create", "propose_update", "propose_supersede"}
FINISHED_RUNS = ("completed", "failed", "interrupted", "cancelled")
MAX_SUBMISSION_BYTES = 200_000
VAULT_FOLDERS = ("00_Inbox", "10_Projects", "20_Sessions", "30_Decisions", "40_Literature_Insights")

SECRETS = [re.compile(p, re.I | re.S) for p in (
    r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?(?:-----END [A-Z ]*PRIVATE KEY-----|\Z)",
    r"\bsk-[A-Za-z0-9_-]{20,}",
    r"\bgh[pousr]_[A-Za-z0-9]{20,}",
    r"\bgithub_pat_[A-Za-z0-9_]{20,}",
    r"\bAIza[0-9A-Za-z_-]{30,}",
    r"\bAKIA[0-9A-Z]{16}\b",
    r"\bxox[abprs]-[A-Za-z0-9-]{10,}",
    r"\btskey-[A-Za-z0-9-]{16,}",
    r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}",
    r"\bbearer\s+[A-Za-z0-9._~+/=-]{20,}",
    r"/pair#token=[A-Za-z0-9._-]+",
    r"\b(?:api[_-]?key|secret|password|passwd|(?:access[_-]?|auth[_-]?|refresh[_-]?)?token|cookie)\b"
    r"[\"']?\s*[:=]\s*[\"']?[A-Za-z0-9._~+/=%-]{8,}",
)]


def redact(text: str) -> tuple[str, bool]:
    found = False
    for pattern in SECRETS:
        text, count = pattern.subn("[REDACTED]", text)
        found = found or count > 0
    return text, found


@dataclass
class Config:
    db: Path      # T3 statev2.sqlite (read only)
    vault: Path   # <Library>/magi
    data: Path    # raw archive, queue, ledger and index; outside the vault

    @property
    def inbox(self) -> Path:
        return self.data / "queue" / "inbox"

    @property
    def index(self) -> Path:
        return self.data / "memory-fts5.sqlite"


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def safe_name(value: str, fallback: str = "untitled") -> str:
    cleaned = unicodedata.normalize("NFKC", value)
    cleaned = re.sub(r"[\\/:*?\"<>|#^\[\]\x00-\x1f]", "", cleaned)
    cleaned = re.sub(r"\s+", "-", cleaned).strip(".-")
    return cleaned[:60] or fallback


@contextlib.contextmanager
def database(path: Path):
    connection = sqlite3.connect(path, timeout=10)
    try:
        with connection:
            yield connection
    finally:
        connection.close()


def ledger(config: Config):
    config.data.mkdir(parents=True, exist_ok=True)
    path = config.data / "ledger.sqlite"
    with database(path) as c:
        c.execute("create table if not exists seen (message_id text primary key, hash text)")
        c.execute("create table if not exists knowledge (id text primary key, path text, created text)")
        c.execute("create table if not exists meta (key text primary key, value text)")
    return database(path)


# --- collecting finished turns ----------------------------------------------------------------

REQUIRED_COLUMNS = {
    "orchestration_v2_projection_messages":
        {"message_id", "thread_id", "run_id", "role", "streaming", "updated_at", "payload_json"},
    "orchestration_v2_projection_runs": {"run_id", "status", "completed_at"},
    "orchestration_v2_projection_threads": {"thread_id", "project_id", "title", "deleted_at"},
    "projection_projects": {"project_id", "workspace_root", "deleted_at"},
    "orchestration_v2_projection_provider_turns":
        {"provider_turn_id", "thread_id", "status", "completed_at", "payload_json"},
}


class SchemaError(RuntimeError):
    pass


@contextlib.contextmanager
def t3_database(path: Path):
    connection = sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True, timeout=5)
    try:
        for table, columns in REQUIRED_COLUMNS.items():
            present = {row[1] for row in connection.execute(f"pragma table_info({table})")}
            if not columns <= present:
                raise SchemaError(f"unsupported T3 schema: {table} lacks {sorted(columns - present)}")
        yield connection
    finally:
        connection.close()


def project_keys(t3: sqlite3.Connection) -> dict[str, tuple[str, str]]:
    """project_id -> (folder-safe key, workspace root). Same folder names get an id suffix."""
    rows = t3.execute("select project_id, workspace_root from projection_projects "
                      "where deleted_at is null order by project_id").fetchall()
    names = [safe_name(Path(root).name, "root") for _, root in rows]
    return {pid: (name if names.count(name) == 1 else f"{name}-{safe_name(pid)[:6]}", root)
            for (pid, root), name in zip(rows, names)}


def record_usage(config: Config, state: sqlite3.Connection, t3: sqlite3.Connection, since: str) -> None:
    """Append one line per finished provider turn; unknown counters stay null, never zero."""
    rows = t3.execute(
        """select provider_turn_id, thread_id, status, completed_at, payload_json
           from orchestration_v2_projection_provider_turns
           where completed_at is not null and completed_at >= ? order by completed_at""", (since,))
    for turn_id, thread_id, status, completed, payload in rows:
        data = json.loads(payload)
        context, turn = data.get("tokenUsage") or {}, data.get("turnTokenUsage") or {}
        key = "turn:" + turn_id
        if not (context or turn) or state.execute("select 1 from seen where message_id = ?", (key,)).fetchone():
            continue
        with (config.data / "usage.jsonl").open("a", encoding="utf-8") as out:
            out.write(json.dumps({
                "timestamp": completed, "thread_id": thread_id, "provider_turn_id": turn_id,
                "status": status,
                "context_tokens": context.get("usedTokens"), "context_window": context.get("maxTokens"),
                "input_tokens": turn.get("inputTokens"), "cached_input_tokens": turn.get("cachedInputTokens"),
                "output_tokens": turn.get("outputTokens"), "counter_scope": "turn"}) + "\n")
        state.execute("insert into seen values (?, '')", (key,))


def collect(config: Config) -> int:
    started = datetime.now(timezone.utc)
    with ledger(config) as state, t3_database(config.db) as t3:
        row = state.execute("select value from meta where key = 'watermark'").fetchone()
        since = row[0] if row else ""
        projects = project_keys(t3)
        marks = ",".join("?" * len(FINISHED_RUNS))
        rows = t3.execute(
            f"""select m.message_id, m.thread_id, m.run_id, m.role, m.payload_json, m.updated_at,
                       r.status, t.title, t.project_id
                from orchestration_v2_projection_messages m
                join orchestration_v2_projection_runs r on r.run_id = m.run_id
                join orchestration_v2_projection_threads t on t.thread_id = m.thread_id
                where m.streaming = 0 and r.status in ({marks}) and t.deleted_at is null
                  and (m.updated_at >= ? or ifnull(r.completed_at, '') >= ?)
                order by m.updated_at""",
            (*FINISHED_RUNS, since, since)).fetchall()
        written = 0
        for message_id, thread_id, run_id, role, payload, updated, status, title, project_id in rows:
            text = str(json.loads(payload).get("text") or "")
            digest = hashlib.sha256(f"{status}\0{text}".encode()).hexdigest()
            known = state.execute("select hash from seen where message_id = ?", (message_id,)).fetchone()
            if known and known[0] == digest:
                continue
            clean, redacted = redact(text)
            target = config.data / "raw-turns" / updated[:7] / f"{safe_name(thread_id)}.jsonl"
            target.parent.mkdir(parents=True, exist_ok=True)
            with target.open("a", encoding="utf-8") as out:
                out.write(json.dumps({
                    "project": projects.get(project_id, ("unknown", ""))[0],
                    "thread_id": thread_id, "thread_title": redact(title or "")[0],
                    "run_id": run_id, "message_id": message_id, "role": role,
                    "run_status": status, "updated_at": updated, "redacted": redacted,
                    "text": clean}, ensure_ascii=False) + "\n")
            state.execute("insert or replace into seen values (?, ?)", (message_id, digest))
            written += 1
        record_usage(config, state, t3, since)
        # Re-read the last hour so a run that finishes around a scan is not missed.
        watermark = (started - timedelta(hours=1)).isoformat(timespec="milliseconds")
        state.execute("insert or replace into meta values ('watermark', ?)",
                      (watermark.replace("+00:00", "Z"),))
        write_projects(config, projects)
    return written


# --- submitted knowledge ----------------------------------------------------------------------

def create_new(path: Path, content: str) -> bool:
    """Atomically create `path`; returns False (and writes nothing) if it already exists."""
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{uuid.uuid4().hex}.tmp")
    temporary.write_text(content, encoding="utf-8", newline="\n")
    try:
        os.link(temporary, path)
        return True
    except FileExistsError:
        return False
    except OSError:  # filesystems without hard links
        if path.exists():
            return False
        os.rename(temporary, path)
        return True
    finally:
        temporary.unlink(missing_ok=True)


def evidence_is_objective(entry: dict, workspace: Path | None) -> bool:
    kind, ref = entry.get("kind"), str(entry.get("ref") or "").strip()
    if not ref:
        return False
    if kind == "doi":
        return re.fullmatch(r"10\.\d{4,9}/\S+", ref) is not None
    if kind == "url":
        return re.match(r"https?://\S+$", ref) is not None
    if kind == "exit_code":
        return type(entry.get("value")) is int
    if kind in ("file", "log", "test_log"):
        path = Path(ref)
        if not path.is_absolute():
            if workspace is None:
                return False
            path = workspace / path
        return path.is_file()
    return False


def validate_item(item: object, workspace: Path | None) -> str | None:
    if not isinstance(item, dict):
        return "item is not an object"
    for key in ("title", "summary"):
        if not isinstance(item.get(key), str) or not item[key].strip():
            return f"{key} is required"
    if item.get("type") not in TYPES:
        return f"type must be one of {sorted(TYPES)}"
    if item.get("status") not in STATUSES:
        return f"status must be one of {sorted(STATUSES)}"
    if item.get("visibility", "project") not in VISIBILITIES:
        return f"visibility must be one of {sorted(VISIBILITIES)}"
    if item.get("operation", "create") not in OPERATIONS:
        return f"operation must be one of {sorted(OPERATIONS)}"
    if item.get("operation", "create") != "create" and not item.get("knowledge_id"):
        return "an update needs knowledge_id"
    evidence = item.get("evidence", [])
    if not isinstance(evidence, list) or not all(isinstance(e, dict) for e in evidence):
        return "evidence must be a list of objects"
    for key in ("conditions", "limitations", "tags", "related_ids"):
        value = item.get(key, [])
        if not isinstance(value, list) or not all(isinstance(v, str) for v in value):
            return f"{key} must be a list of strings"
    if item["status"] == "verified" and not any(evidence_is_objective(e, workspace) for e in evidence):
        return ("verified needs objective evidence: an existing file/log/test_log, "
                "an exit_code with value, a doi or a url")
    return None


def knowledge_id(project: str, item: dict) -> str:
    parts = [project, item["type"], item["title"], item["summary"],
             item.get("operation", "create"), str(item.get("knowledge_id") or "")]
    normalized = "\0".join(" ".join(unicodedata.normalize("NFKC", p).lower().split()) for p in parts)
    return "K-" + hashlib.sha256(normalized.encode()).hexdigest()[:12]


def render_note(kid: str, project: str, submission: dict, item: dict) -> str:
    visibility = item.get("visibility", "project")
    # Sharing across projects is a human decision; the request is only recorded.
    effective = "project" if visibility == "shared" else visibility
    meta = {"knowledge_id": kid, "revision": 1, "type": item["type"], "project": project,
            "status": item["status"], "visibility": effective,
            "source": str(submission.get("session_id") or submission.get("job_id") or "unknown"),
            "provider": str(submission.get("provider") or "unknown"), "created": now_iso(),
            "tags": item.get("tags", [])}
    if visibility == "shared":
        meta["requested_visibility"] = "shared"
    if item.get("operation", "create") != "create":
        meta["proposes"] = f"{item['operation']} {item['knowledge_id']}"
    lines = ["---", *(f"{k}: {json.dumps(v, ensure_ascii=False)}" for k, v in meta.items()), "---", "",
             f"# {' '.join(item['title'].split())}", "", item["summary"].strip(), ""]
    for heading, key in (("適用条件", "conditions"), ("制限", "limitations")):
        if item.get(key):
            lines += [f"## {heading}", "", *(f"- {v}" for v in item[key]), ""]
    if item.get("evidence"):
        lines += ["## 根拠", ""]
        for e in item["evidence"]:
            value = f" = {e['value']}" if "value" in e else ""
            lines.append(f"- {e.get('kind', '?')}: {e.get('ref', '')}{value}")
        lines.append("")
    if item.get("related_ids"):
        lines += ["## 関連知識", "", *(f"- [[{v}]]" for v in item["related_ids"]), ""]
    return "\n".join(lines)


def note_folder(config: Config, project: str, item: dict) -> Path:
    if item.get("operation", "create") != "create" or item["status"] in ("proposed", "disputed"):
        return config.vault / "00_Inbox"
    if item["type"] == "decision":
        return config.vault / "30_Decisions"
    if item["type"] == "research" and any(e.get("kind") in ("doi", "url") for e in item.get("evidence", [])):
        return config.vault / "40_Literature_Insights"
    return config.vault / "10_Projects" / project


def move_aside(config: Config, source: Path, bucket: str, reason: str = "") -> None:
    folder = config.data / "queue" / bucket
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / f"{datetime.now():%Y%m%d-%H%M%S}-{uuid.uuid4().hex[:6]}-{source.name}"
    os.replace(source, target)
    if reason:
        target.with_name(target.name + ".reason.txt").write_text(reason + "\n", encoding="utf-8")


def codex_option(config: Config, name: str, default: bool) -> bool:
    """A switch from MAGI's Codex provider settings (settings.json beside the T3 database)."""
    try:
        settings = json.loads((config.db.parent / "settings.json").read_text(encoding="utf-8"))
        value = settings["providerInstances"]["codex"]["config"][name]
    except (OSError, ValueError, KeyError, TypeError):
        return default
    return value if isinstance(value, bool) else default


def ingest(config: Config) -> dict[str, int]:
    counts = {"written": 0, "duplicate": 0, "rejected": 0, "quarantined": 0}
    config.inbox.mkdir(parents=True, exist_ok=True)
    if not codex_option(config, "saveKnowledge", True):
        return counts  # submissions stay queued until saving is turned back on
    for source in sorted(config.inbox.glob("*.json")):
        try:
            if source.stat().st_size > MAX_SUBMISSION_BYTES:
                raise ValueError("submission is too large")
            raw = source.read_text(encoding="utf-8-sig")
            if redact(raw)[1]:
                move_aside(config, source, "quarantine", "looks like it contains a credential")
                counts["quarantined"] += 1
                continue
            submission = json.loads(raw)
            if not isinstance(submission, dict) or submission.get("schema_version") != 1:
                raise ValueError("schema_version must be 1")
            project = submission.get("project_id")
            items = submission.get("items")
            if not isinstance(project, str) or not project.strip() or not isinstance(items, list):
                raise ValueError("project_id and items are required")
        except json.JSONDecodeError as error:
            if time.time() - source.stat().st_mtime > 60:  # not a file still being written
                move_aside(config, source, "rejected", str(error))
                counts["rejected"] += 1
            continue
        except (ValueError, UnicodeError) as error:
            move_aside(config, source, "rejected", str(error))
            counts["rejected"] += 1
            continue
        project = safe_name(project)
        root = submission.get("workspace_root")
        if isinstance(root, str) and root:
            with index_database(config) as index:
                here = os.path.normcase(os.path.abspath(root))
                match = index.execute("select key from projects where root = ?", (here,)).fetchone()
                if match:
                    project = match[0]
        workspace = Path(root) if isinstance(root, str) and Path(root).is_dir() else None
        reasons = []
        with ledger(config) as state:
            for number, item in enumerate(items):
                problem = validate_item(item, workspace)
                if problem:
                    reasons.append(f"item {number}: {problem}")
                    counts["rejected"] += 1
                    continue
                kid = knowledge_id(project, item)
                if state.execute("select 1 from knowledge where id = ?", (kid,)).fetchone():
                    counts["duplicate"] += 1
                    continue
                path = note_folder(config, project, item) / f"{kid}-{safe_name(item['title'])}.md"
                note = render_note(kid, project, submission, item)
                if create_new(path, note):
                    counts["written"] += 1
                else:
                    counts["duplicate"] += 1
                state.execute("insert into knowledge values (?, ?, ?)",
                              (kid, path.relative_to(config.vault).as_posix(), now_iso()))
        if reasons:
            move_aside(config, source, "rejected", "\n".join(reasons))
        else:
            move_aside(config, source, "done")
    return counts


def submit(config: Config, file: Path) -> Path:
    content = file.read_text(encoding="utf-8-sig")
    json.loads(content)
    target = config.inbox / f"{uuid.uuid4()}.json"
    create_new(target, content)
    return target


# --- search index -----------------------------------------------------------------------------

def index_database(config: Config):
    config.data.mkdir(parents=True, exist_ok=True)
    with database(config.index) as c:
        c.execute("pragma journal_mode = wal")
        c.execute("create virtual table if not exists docs using fts5("
                  "path unindexed, project unindexed, visibility unindexed, status unindexed,"
                  " title, body, tokenize = 'trigram')")
        c.execute("create table if not exists files (path text primary key, mtime integer, size integer)")
        c.execute("create table if not exists projects (root text primary key, key text)")
    return database(config.index)


def write_projects(config: Config, projects: dict[str, tuple[str, str]]) -> None:
    with index_database(config) as index:
        index.execute("delete from projects")
        index.executemany("insert or replace into projects values (?, ?)",
                          [(os.path.normcase(os.path.abspath(root)), key) for key, root in projects.values()])


def frontmatter(content: str) -> tuple[dict[str, object], str]:
    match = re.match(r"---\r?\n(.*?)\r?\n---\r?\n?", content, re.S)
    if not match:
        return {}, content
    meta: dict[str, object] = {}
    for line in match.group(1).splitlines():
        key, separator, value = line.partition(":")
        if separator:
            try:
                meta[key.strip()] = json.loads(value.strip())
            except json.JSONDecodeError:
                meta[key.strip()] = value.strip().strip("\"'")
    return meta, content[match.end():]


def reindex(config: Config) -> int:
    changed = 0
    present: set[str] = set()
    with index_database(config) as index:
        aliases: dict[str, set[str]] = {}
        for root, key in index.execute("select root, key from projects"):
            aliases.setdefault(safe_name(Path(root).name, "root"), set()).add(key)
        # Revisit cached files after a project mapping change or the BOM parser upgrade.
        mapping = json.dumps(sorted((name, sorted(keys)) for name, keys in aliases.items()))
        index.execute("create table if not exists index_state (mapping text)")
        if index.execute("select mapping from index_state").fetchone() != (mapping,):
            index.execute("delete from files")
            index.execute("delete from docs")
            index.execute("delete from index_state")
            index.execute("insert into index_state values (?)", (mapping,))
        known = {p: (m, s) for p, m, s in index.execute("select path, mtime, size from files")}
        for file in config.vault.rglob("*.md") if config.vault.is_dir() else []:
            relative = file.relative_to(config.vault)
            if any(part.startswith(".") for part in relative.parts) or file.is_symlink():
                continue
            path = "magi/" + relative.as_posix()
            stat = file.stat()
            present.add(path)
            if known.get(path) == (stat.st_mtime_ns, stat.st_size):
                continue
            if stat.st_size > MAX_SUBMISSION_BYTES:
                index.execute("delete from docs where path = ?", (path,))
                index.execute("insert or replace into files values (?, ?, ?)",
                              (path, stat.st_mtime_ns, stat.st_size))
                changed += 1
                continue
            content = file.read_text(encoding="utf-8-sig", errors="replace")
            meta, body = frontmatter(content)
            in_project = len(relative.parts) > 2 and relative.parts[0] == "10_Projects"
            project = str(meta.get("project") or (relative.parts[1] if in_project else ""))
            candidates = aliases.get(project, set())
            if len(candidates) == 1:
                project = next(iter(candidates))
            elif in_project and relative.parts[1] in candidates:
                project = relative.parts[1]
            visibility = str(meta.get("visibility") or ("project" if project else "shared")).lower()
            if visibility not in VISIBILITIES:
                visibility = "private"  # unreadable label: fail closed
            heading = re.search(r"^#\s+(.+)$", body, re.M)
            index.execute("delete from docs where path = ?", (path,))
            if visibility != "private":
                index.execute("insert into docs values (?, ?, ?, ?, ?, ?)",
                              (path, project, visibility, str(meta.get("status") or ""),
                               heading.group(1).strip() if heading else file.stem, content))
            index.execute("insert or replace into files values (?, ?, ?)",
                          (path, stat.st_mtime_ns, stat.st_size))
            changed += 1
        for path in set(known) - present:
            index.execute("delete from docs where path = ?", (path,))
            index.execute("delete from files where path = ?", (path,))
            changed += 1
    return changed


# --- review (manual) --------------------------------------------------------------------------

def review(config: Config) -> Path | None:
    """List notes a person should look at. Proposes only; nothing is merged, moved or edited."""
    by_title: dict[tuple[str, str], list[tuple[str, str]]] = {}
    waiting = []
    for file in sorted(config.vault.rglob("K-*.md")):
        meta, body = frontmatter(file.read_text(encoding="utf-8-sig", errors="replace"))
        heading = re.search(r"^#\s+(.+)$", body, re.M)
        title = " ".join(unicodedata.normalize("NFKC", heading.group(1) if heading else file.stem).lower().split())
        link, status = f"[[{file.stem}]]", str(meta.get("status") or "")
        by_title.setdefault((str(meta.get("project") or ""), title), []).append((link, status))
        if file.parent.name == "00_Inbox":
            waiting.append(f"- {link}（{status}{'、' + str(meta['proposes']) if 'proposes' in meta else ''}）")
    sections = []
    duplicates = [notes for notes in by_title.values() if len(notes) > 1]
    if duplicates:
        sections.append("## 同じ題名のノート（統合・矛盾の確認）\n\n" +
                        "\n".join("- " + " / ".join(f"{link}（{status}）" for link, status in notes)
                                  for notes in duplicates))
    if waiting:
        sections.append("## 未確認の候補・更新提案\n\n" + "\n".join(waiting))
    if not sections:
        return None
    path = config.vault / "00_Inbox" / f"review-{datetime.now():%Y%m%d-%H%M%S}-{uuid.uuid4().hex[:4]}.md"
    create_new(path, '---\nvisibility: "private"\n---\n\n# 知識レビュー候補\n\n' + "\n\n".join(sections) + "\n")
    return path


# --- running ----------------------------------------------------------------------------------

def prepare_vault(config: Config) -> None:
    for folder in VAULT_FOLDERS:
        (config.vault / folder).mkdir(parents=True, exist_ok=True)
    create_new(config.vault / "Index.md",
               "# MAGI 知識台帳\n\nMAGI の memory daemon が作る領域。daemon は新しいノートを作るだけで、"
               "既存のファイルは書き換えない。\n\n"
               "- `00_Inbox/` 未確認の候補・更新提案\n- `10_Projects/` プロジェクト別の知見\n"
               "- `20_Sessions/` セッションの引き継ぎ\n- `30_Decisions/` 設計判断\n"
               "- `40_Literature_Insights/` 文献・調査（出典つき）\n")


def cycle(config: Config) -> dict[str, object]:
    report: dict[str, object] = {"at": now_iso()}
    # A problem in one stage (schema change, locked database) must not stop the others.
    for name, stage in (("collected", collect), ("knowledge", ingest), ("indexed", reindex)):
        try:
            report[name] = stage(config)
        except Exception as error:  # reported in status.json, retried next cycle
            report[name] = f"error: {type(error).__name__}: {error}"
    status = config.data / "status.json"
    temporary = status.with_suffix(".tmp")
    temporary.write_text(json.dumps(report, ensure_ascii=False), encoding="utf-8")
    os.replace(temporary, status)
    return report


def acquire_lock(config: Config):
    config.data.mkdir(parents=True, exist_ok=True)
    handle = open(config.data / "daemon.lock", "a+")
    try:
        if os.name == "nt":
            import msvcrt
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        handle.close()
        return None
    return handle


def default_config(args: argparse.Namespace) -> Config:
    base = Path(os.environ.get("MAGI_HERMES_BASE_DIR") or Path(__file__).resolve().parents[3] / ".hermes-magi")
    return Config(db=Path(args.db or base / "userdata" / "statev2.sqlite"),
                  vault=Path(args.vault or os.environ.get("MAGI_VAULT_DIR") or Path(r"G:\マイドライブ\Library\magi")),
                  data=Path(args.data or base / "memory-archive"))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("run", "submit", "status", "review"))
    parser.add_argument("--stderr-log")
    parser.add_argument("--db")
    parser.add_argument("--vault")
    parser.add_argument("--data")
    parser.add_argument("--file", help="knowledge.json to submit")
    parser.add_argument("--once", action="store_true")
    parser.add_argument("--interval", type=int, default=60)
    args = parser.parse_args(argv)
    if args.stderr_log:
        log = Path(args.stderr_log)
        log.parent.mkdir(parents=True, exist_ok=True)
        sys.stderr = log.open("a", encoding="utf-8", buffering=1)
    config = default_config(args)
    if args.command == "submit":
        if not args.file:
            parser.error("submit needs --file")
        print(submit(config, Path(args.file)))
        return 0
    if args.command == "status":
        status = config.data / "status.json"
        print(status.read_text(encoding="utf-8") if status.exists() else "no cycle has run yet")
        return 0
    if args.command == "review":
        print(review(config) or "nothing to review")
        return 0
    lock = acquire_lock(config)
    if lock is None:
        print("memory daemon is already running", file=sys.stderr)
        return 1
    while True:
        try:
            if not config.vault.parent.exists():
                raise FileNotFoundError(config.vault.parent)
            prepare_vault(config)
            report = cycle(config)
        except OSError as error:
            report = {"vault": f"error: {error}"}
            print(report, file=sys.stderr, flush=True)
        if args.once:
            print(json.dumps(report, ensure_ascii=False))
            return 1 if any(str(v).startswith("error:") for v in report.values()) else 0
        time.sleep(max(args.interval, 5))


if __name__ == "__main__":
    sys.exit(main())

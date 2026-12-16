import contextlib
import io
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

import memory_daemon as daemon
import refresh


def make_t3(path: Path, workspace: Path) -> None:
    c = sqlite3.connect(path)
    c.executescript(
        """
        create table projection_projects (project_id text, workspace_root text, deleted_at text);
        create table orchestration_v2_projection_threads
          (thread_id text, project_id text, title text, deleted_at text, active_provider_thread_id text);
        create table orchestration_v2_projection_runs
          (run_id text, thread_id text, status text, requested_at text, completed_at text,
           payload_json text default '{}');
        create table orchestration_v2_projection_messages
          (message_id text, thread_id text, run_id text, role text, streaming int,
           updated_at text, payload_json text);
        create table orchestration_v2_projection_provider_turns
          (provider_turn_id text, thread_id text, provider_thread_id text, status text,
           started_at text, completed_at text, payload_json text);
        create table orchestration_v2_projection_provider_threads (provider_thread_id text, payload_json text);
        create table orchestration_v2_projection_runtime_requests (thread_id text, status text);
        """)
    c.execute("insert into projection_projects values ('p1', ?, null)", (str(workspace),))
    c.execute("insert into orchestration_v2_projection_threads values ('mcp:t1', 'p1', '題名', null, 'p')")
    for run, status, completed in (("r1", "completed", "2026-12-08T00:00:00.000Z"), ("r2", "running", None)):
        c.execute("insert into orchestration_v2_projection_runs (run_id, thread_id, status, completed_at) "
                  "values (?, 'mcp:t1', ?, ?)", (run, status, completed))
    c.execute("insert into orchestration_v2_projection_provider_turns values "
              "('pt1', 'mcp:t1', 'p', 'completed', '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:01.000Z', ?)",
              (json.dumps({"tokenUsage": {"usedTokens": 70000}}),))
    for mid, run, streaming, text in (
        ("m1", "r1", 0, "done, key sk-abcdefghijklmnopqrstuvwx"),
        ("m2", "r2", 0, "still running"),
        ("m3", "r1", 1, "half written"),
    ):
        c.execute("insert into orchestration_v2_projection_messages values (?, 'mcp:t1', ?, 'assistant', ?, ?, ?)",
                  (mid, run, streaming, "2026-12-08T00:00:00.000Z", json.dumps({"text": text})))
    c.commit()
    c.close()


def item(**overrides):
    base = {"type": "troubleshooting", "title": "ph.x のメモリ不足", "summary": "再現条件を記録した。",
            "status": "observed", "evidence": []}
    return {**base, **overrides}


class MemoryDaemonTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="magi-メモリ-")
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        self.workspace = root / "研究プロジェクト"
        self.workspace.mkdir()
        self.config = daemon.Config(db=root / "statev2.sqlite", vault=root / "Library" / "magi", data=root / "data")
        make_t3(self.config.db, self.workspace)
        daemon.prepare_vault(self.config)

    def submit(self, *items, **extra):
        payload = {"schema_version": 1, "project_id": "研究プロジェクト", "items": list(items), **extra}
        source = Path(self.tmp.name) / "knowledge.json"
        source.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        daemon.submit(self.config, source)
        return daemon.ingest(self.config)

    def notes(self):
        return sorted(p for p in self.config.vault.rglob("K-*.md"))

    def test_collects_only_finished_messages_once_and_redacts(self):
        before = self.config.db.read_bytes()
        self.assertEqual(daemon.collect(self.config), 1)
        self.assertEqual(daemon.collect(self.config), 0)
        lines = [json.loads(line) for f in (self.config.data / "raw-turns").rglob("*.jsonl")
                 for line in f.read_text(encoding="utf-8").splitlines()]
        self.assertEqual([line["message_id"] for line in lines], ["m1"])
        self.assertTrue(lines[0]["redacted"])
        self.assertNotIn("sk-abc", lines[0]["text"])
        self.assertEqual(lines[0]["project"], "研究プロジェクト")
        self.assertEqual(self.config.db.read_bytes(), before)
        usage = (self.config.data / "usage.jsonl").read_text(encoding="utf-8").splitlines()
        self.assertEqual(len(usage), 1)
        self.assertIsNone(json.loads(usage[0])["input_tokens"])

    def test_unknown_schema_is_held_without_losing_other_stages(self):
        self.config.db.unlink()
        sqlite3.connect(self.config.db).close()
        report = daemon.cycle(self.config)
        self.assertIn("SchemaError", report["collected"])
        self.assertIsInstance(report["indexed"], int)

    def test_verified_needs_objective_evidence(self):
        self.assertEqual(self.submit(item(status="verified"))["rejected"], 1)
        missing = [{"kind": "log", "ref": "nope.log"}]
        self.assertEqual(self.submit(item(status="verified", evidence=missing))["rejected"], 1)
        self.assertEqual(self.notes(), [])
        (self.workspace / "run.log").write_text("JOB DONE")
        result = self.submit(item(status="verified", evidence=[{"kind": "log", "ref": "run.log"}]),
                             workspace_root=str(self.workspace))
        self.assertEqual(result["written"], 1)
        self.assertEqual(self.notes()[0].parent.name, "研究プロジェクト")

    def test_provider_switches_pause_saving_and_enable_refresh(self):
        def switches(**values):
            (self.config.db.parent / "settings.json").write_text(
                json.dumps({"providerInstances": {"codex": {"config": values}}}))

        switches(saveKnowledge=False, autoSessionRefresh=True)
        self.assertEqual(self.submit(item())["written"], 0)
        self.assertEqual(self.notes(), [])
        self.assertTrue(refresh.settings(self.config)["auto"])
        switches()
        self.assertEqual(daemon.ingest(self.config)["written"], 1)
        self.assertFalse(refresh.settings(self.config)["auto"])

    def test_review_only_proposes(self):
        self.assertIsNone(daemon.review(self.config))
        self.submit(item(), item(summary="別の原因だった。"), item(title="仮の案", status="proposed"))
        before = {p: p.read_bytes() for p in self.notes()}
        report = daemon.review(self.config).read_text(encoding="utf-8")
        self.assertIn("同じ題名", report)
        self.assertIn("仮の案", report)
        self.assertEqual({p: p.read_bytes() for p in self.notes()}, before)

    def test_secrets_are_quarantined(self):
        result = self.submit(item(summary="password = hunter2hunter2"))
        self.assertEqual(result["quarantined"], 1)
        self.assertEqual(self.notes(), [])

    def test_duplicates_and_human_edits_never_overwrite(self):
        self.assertEqual(self.submit(item())["written"], 1)
        note = self.notes()[0]
        note.write_text("人が書き換えた", encoding="utf-8")
        self.assertEqual(self.submit(item(title="ph.x  のメモリ不足"))["duplicate"], 1)
        update = item(operation="propose_update", knowledge_id=note.name[:14], summary="追加の条件。")
        self.assertEqual(self.submit(update)["written"], 1)
        self.assertEqual(note.read_text(encoding="utf-8"), "人が書き換えた")
        self.assertIn("00_Inbox", [p.parent.name for p in self.notes()])

    def test_losing_the_ledger_does_not_duplicate_or_overwrite(self):
        self.submit(item())
        note = self.notes()[0]
        note.write_text("edited", encoding="utf-8")
        (self.config.data / "ledger.sqlite").unlink()
        self.assertEqual(self.submit(item())["duplicate"], 1)
        self.assertEqual(note.read_text(encoding="utf-8"), "edited")

    def test_index_hides_private_and_records_projects(self):
        self.submit(item(), item(title="内緒の覚え書き", visibility="private"),
                    item(title="共有したい話", visibility="shared"))
        daemon.collect(self.config)
        daemon.reindex(self.config)
        with daemon.index_database(self.config) as index:
            rows = dict(index.execute("select title, visibility from docs where path like '%K-%'"))
            self.assertEqual(rows, {"ph.x のメモリ不足": "project", "共有したい話": "project"})
            self.assertEqual(len(index.execute("select path from docs where docs match '\"メモリ不足\"'").fetchall()), 1)
            self.assertEqual([k for _, k in index.execute("select root, key from projects")], ["研究プロジェクト"])
        for note in self.notes():
            note.unlink()
        daemon.reindex(self.config)
        with daemon.index_database(self.config) as index:
            self.assertEqual(index.execute("select count(*) from docs where path like '%K-%'").fetchone()[0], 0)

    def test_bom_private_and_oversize_remove_previous_hits(self):
        note = self.config.vault / "public.md"
        note.write_text("# public", encoding="utf-8")
        daemon.reindex(self.config)
        private = self.config.vault / "private.md"
        private.write_text("---\nvisibility: private\n---\n# secret", encoding="utf-8-sig")
        note.write_text("x" * (daemon.MAX_SUBMISSION_BYTES + 1), encoding="utf-8")
        daemon.reindex(self.config)
        with daemon.index_database(self.config) as index:
            self.assertEqual(index.execute("select count(*) from docs where path in "
                                           "('magi/public.md','magi/private.md')").fetchone(), (0,))
            self.assertEqual(index.execute("select size from files where path='magi/public.md'").fetchone(),
                             (daemon.MAX_SUBMISSION_BYTES + 1,))

    def test_canonical_and_legacy_project_keys(self):
        key = self.workspace.name + "-abc123"
        daemon.write_projects(self.config, {"abc123": (key, str(self.workspace))})
        self.submit(item(), workspace_root=str(self.workspace), project_id="old")
        self.assertIn(key, str(next(iter(self.notes()))))
        (self.config.vault / "legacy.md").write_text(
            f"---\nproject: {self.workspace.name}\n---\n# Legacy", encoding="utf-8")
        daemon.reindex(self.config)
        with daemon.index_database(self.config) as index:
            self.assertEqual(index.execute("select project from docs where title='Legacy'").fetchone(), (key,))

    def test_reject_external_references(self):
        outside = Path(self.tmp.name) / "outside.md"
        outside.touch()
        errors = refresh.validate(self.config, self.handoff(
            changed_files=["../outside.md"], memory_refs=["magi/../../outside.md"]))
        self.assertEqual(len(errors), 2)

    def handoff(self, **overrides):
        (self.workspace / "solver.py").write_text("x")
        base = {"schema_version": 1, "goal": "収束を確認する", "next_actions": ["テストを実行"],
                "changed_files": ["solver.py"], "approval_required": False,
                "workspace_root": str(self.workspace)}
        return {**base, **overrides}

    def run_prepare(self, handoff):
        path = Path(self.tmp.name) / "handoff.json"
        path.write_text(json.dumps(handoff, ensure_ascii=False), encoding="utf-8")
        argv = ["prepare", "--thread", "mcp:t1", "--file", str(path), "--db", str(self.config.db),
                "--vault", str(self.config.vault), "--data", str(self.config.data)]
        out, err = io.StringIO(), io.StringIO()
        out.reconfigure = lambda **_: None
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            return refresh.main(argv), out.getvalue(), err.getvalue()

    def sessions(self):
        return list((self.config.vault / "20_Sessions").rglob("*.md"))

    def test_handoff_is_checked_against_reality(self):
        for bad in (self.handoff(changed_files=["missing.py"]), self.handoff(approval_required=True),
                    self.handoff(next_actions=[]), self.handoff(goal="長" * 5000),
                    self.handoff(repositories=[{"path": ".", "commit": "0000000"}]),
                    self.handoff(constraints=["token=abcdefghijkl"])):
            code, out, err = self.run_prepare(bad)
            self.assertEqual((code, out), (1, ""), bad)
            self.assertIn("HANDOFF_FAILED", err)
        self.assertEqual(self.sessions(), [])
        code, out, _ = self.run_prepare(self.handoff())
        self.assertEqual(code, 0)
        self.assertIn("solver.py", out)
        self.assertEqual(len(self.sessions()), 1)

    def test_pending_approval_blocks_and_auto_is_off_by_default(self):
        self.assertFalse(refresh.check(self.config, "mcp:t1")["rotate"])
        self.config.data.mkdir(parents=True, exist_ok=True)
        (self.config.data / "refresh.json").write_text('{"auto": true, "threshold": 60000}')
        self.assertTrue(refresh.check(self.config, "mcp:t1")["rotate"])
        connection = sqlite3.connect(self.config.db)
        connection.execute("insert into orchestration_v2_projection_runtime_requests values ('mcp:t1', 'pending')")
        connection.commit()
        connection.close()
        self.assertFalse(refresh.check(self.config, "mcp:t1")["rotate"])
        self.assertEqual(self.run_prepare(self.handoff())[0], 1)


if __name__ == "__main__":
    unittest.main()

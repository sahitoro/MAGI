import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { handle } from "../src/mcpServer.ts";
import { openVaultIndex } from "../src/vaultIndex.ts";

describe("vault index", () => {
  it("shows a project's notes only inside that project, plus shared notes", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "magi-vault-"));
    try {
      const indexPath = path.join(root, "index.sqlite");
      const mine = path.join(root, "研究A");
      const other = path.join(root, "研究B");
      const db = new DatabaseSync(indexPath);
      db.exec(
        "create virtual table docs using fts5(path unindexed, project unindexed, visibility unindexed," +
          " status unindexed, title, body, tokenize='trigram'); create table projects (root text, key text);",
      );
      const add = db.prepare("insert into docs values (?, ?, ?, 'observed', ?, ?)");
      add.run("magi/a.md", "研究A", "project", "収束", "計算が収束しない原因");
      add.run("magi/b.md", "研究B", "project", "別件", "計算が収束しない原因");
      add.run("magi/s.md", "", "shared", "共通", "計算が収束しない原因");
      const project = db.prepare("insert into projects values (?, ?)");
      for (const [dir, key] of [[mine, "研究A"], [other, "研究B"]] as const) {
        project.run(process.platform === "win32" ? dir.toLowerCase() : dir, key);
      }
      db.close();

      const work = path.join(root, "linked");
      const admin = path.join(mine, ".git", "worktrees", "linked");
      mkdirSync(admin, { recursive: true });
      mkdirSync(work);
      writeFileSync(path.join(work, ".git"), "gitdir: " + admin);
      writeFileSync(path.join(admin, "commondir"), "../..");
      writeFileSync(path.join(admin, "gitdir"), path.join(work, ".git"));
      const linked = openVaultIndex(indexPath, path.join(work, "src"));
      assert.match(linked.read("magi/a.md"), /収束/);
      assert.throws(() => linked.read("magi/b.md"));

      const inside = openVaultIndex(indexPath, path.join(mine, "src"));
      for (const query of ["収束しない", "計算"]) {
        assert.deepEqual(inside.search(query, 10).map((hit) => hit.path).sort(), ["magi/a.md", "magi/s.md"]);
      }
      assert.throws(() => inside.read("magi/b.md"));
      assert.match(inside.read("magi/a.md"), /収束/);
      assert.deepEqual(openVaultIndex(indexPath, root).list().map((row) => row.path), ["magi/s.md"]);
      assert.deepEqual(inside.search('"%_ 計算', 10), []);

      const response = handle(
        root,
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "knowledge_search", arguments: { query: "収束しない" } } },
        "agent",
        inside,
      ) as { result: { content: { text: string }[] } };
      assert.match(response.result.content[0]!.text, /magi\/a\.md/);
      assert.doesNotMatch(response.result.content[0]!.text, /magi\/b\.md/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

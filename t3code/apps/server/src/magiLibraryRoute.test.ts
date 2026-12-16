// @effect-diagnostics nodeBuiltinImport:off
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "@effect/vitest";
import { readMagiLibrary } from "./magiLibraryRoute.ts";

it("merges library sources in priority order and tolerates a broken index", () => {
  const home = mkdtempSync(join(tmpdir(), "magi-library-"));
  const base = join(home, ".hermes-magi");
  const project = join(base, "project-library");
  const shared = join(home, "MAGI-library");
  function put(root: string, file: string, text: string) {
    const target = join(root, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  try {
    for (const root of [project, shared]) {
      put(root, "knowledge/a.md", root === project ? "# Local" : "# Shared");
      put(root, "proposals/a.json", JSON.stringify({ title: root }));
      put(root, "skills/a/SKILL.md", "---\r\ndescription: " + (root === project ? "local" : "shared") + "\r\n---");
    }
    put(shared, "library/b.md", "# B");
    put(shared, "skills/b/SKILL.md", "---\ndescription: shared\n---");
    put(base, "caches/skills/b/SKILL.md", "body\n---\ndescription: ignored\n---");
    put(base, "memory-archive/memory-fts5.sqlite", "");
    const file = join(base, "memory-archive/memory-fts5.sqlite");
    const db = new DatabaseSync(file);
    try {
      db.exec("CREATE TABLE docs(path, title, body, visibility); INSERT INTO docs VALUES ('v.md','Vault','text','shared'),('hidden.md','Hidden','','private'),('knowledge/a.md','Duplicate','','project')");
    } finally {
      db.close();
    }
    const result = readMagiLibrary(base, home);
    expect(result.knowledge.map(doc => doc.title)).toEqual(["Local", "Vault"]);
    expect(result.library.map(doc => doc.title)).toEqual(["B"]);
    expect(result.proposals.map(item => item.title)).toEqual([project]);
    expect(result.approvedSkills).toEqual([{ name: "a", description: "local" }, { name: "b", description: "" }]);
    writeFileSync(file, "invalid");
    expect(readMagiLibrary(base, home).knowledge).toHaveLength(1);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

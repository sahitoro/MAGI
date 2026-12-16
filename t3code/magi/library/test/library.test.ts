import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import { envCommands, planEnv } from "../src/env.ts";
import { addToLibrary, readDocument, search } from "../src/knowledge.ts";
import { handle } from "../src/mcpServer.ts";
import { layout, skillTargets } from "../src/paths.ts";
import {
  applyImport,
  applySync,
  groupSkills,
  mirrorSkills,
  planImport,
  planSync,
  pruneStaleLinks,
  readFrontmatter,
  scanSkills,
  writeAntigravitySkillsJson,
} from "../src/skills.ts";

const scratch = mkdtempSync(join(tmpdir(), "magi-library-test-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

let counter = 0;
function fresh() {
  const home = join(scratch, `case-${counter++}`);
  const root = join(home, "MAGI-library");
  mkdirSync(root, { recursive: true });
  return { home, root };
}

function skill(parent: string, name: string, body = "body") {
  const dir = join(parent, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "SKILL.md"),
    `---\nname: ${name}\ndescription: test ${name}\n---\n${body}\n`,
  );
  return dir;
}

describe("skills", () => {
  it("links the actual folder under its declared name and tolerates cycles", () => {
    const { home, root } = fresh();
    const source = join(home, "source");
    const dir = skill(source, "physical");
    writeFileSync(join(dir, "SKILL.md"), "---\nname: logical\n---\n");
    symlinkSync(dir, join(dir, "loop"), "junction");
    const targets = skillTargets({}, home);
    const actions = planSync(root, targets, source);
    assert.equal(actions[0]?.sourceDir, realpathSync(dir));
    applySync(root, actions, { replace: false });
    assert.deepEqual(pruneStaleLinks(targets, new Set(actions.map(a => a.name)), [source]), []);
    assert.equal(realpathSync(join(targets[0]!.dir, "logical")), realpathSync(dir));
  });

  it("counts a linked copy once and reports same-named skills with different content", () => {
    const { home } = fresh();
    const agents = join(home, ".agents", "skills");
    const claude = join(home, ".claude", "skills");
    const codex = join(home, ".codex", "skills");
    const shared = skill(agents, "shared");
    mkdirSync(claude, { recursive: true });
    symlinkSync(shared, join(claude, "shared"), "junction");
    skill(claude, "paper-review", "claude version");
    skill(codex, "paper-review", "codex version");
    skill(codex, ".system");

    const groups = groupSkills([claude, codex, agents]);
    assert.deepEqual(
      groups.map((group) => [group.name, group.variants.length]),
      [
        ["paper-review", 2],
        ["shared", 1],
      ],
    );
  });

  it("imports only undecided-free skills until a resolution names one, and leaves sources alone", () => {
    const { home, root } = fresh();
    const claude = join(home, ".claude", "skills");
    const codex = join(home, ".codex", "skills");
    skill(claude, "only-claude");
    const chosen = skill(claude, "dup", "A");
    skill(codex, "dup", "B");

    let actions = planImport(root, [claude, codex]);
    assert.deepEqual(
      actions.map((action) => [action.name, action.kind]),
      [
        ["dup", "conflict"],
        ["only-claude", "import"],
      ],
    );

    writeFileSync(layout(root).resolutions, JSON.stringify({ dup: chosen }));
    actions = planImport(root, [claude, codex]);
    applyImport(root, actions);
    assert.match(readFileSync(join(root, "skills", "dup", "SKILL.md"), "utf8"), /A/);
    assert.ok(existsSync(join(root, "skills", "only-claude", "SKILL.md")));
    assert.match(readFileSync(join(codex, "dup", "SKILL.md"), "utf8"), /B/);
    assert.deepEqual(
      Object.keys(JSON.parse(readFileSync(layout(root).skillsLock, "utf8"))).sort(),
      ["dup", "only-claude"],
    );
    assert.ok(planImport(root, [claude, codex]).every((action) => action.kind === "present"));
  });

  it("links library skills into every agent and leaves existing folders unless told to replace", () => {
    const { home, root } = fresh();
    skill(join(root, "skills"), "alpha");
    skill(join(root, "skills"), "beta");
    const targets = skillTargets({}, home);
    const claude = targets.find((target) => target.id === "claude")!.dir;
    skill(claude, "beta", "someone else's");

    const plan = planSync(root, targets);
    assert.equal(plan.filter((action) => action.kind === "link").length, 5);
    const blocked = plan.filter((action) => action.kind === "blocked");
    assert.deepEqual(
      blocked.map((action) => [action.target, action.name]),
      [["claude", "beta"]],
    );

    applySync(root, plan, { replace: false });
    assert.match(readFileSync(join(claude, "beta", "SKILL.md"), "utf8"), /someone else's/);
    assert.ok(lstatSync(join(targets[1]!.dir, "alpha")).isSymbolicLink());
    assert.equal(
      realpathSync(join(targets[2]!.dir, "alpha")).toLowerCase(),
      realpathSync(join(root, "skills", "alpha")).toLowerCase(),
    );

    const result = applySync(root, planSync(root, targets), { replace: true, now: new Date(0) });
    assert.equal(result.backedUp.length, 1);
    assert.match(readFileSync(join(result.backedUp[0]!, "SKILL.md"), "utf8"), /someone else's/);
    assert.ok(planSync(root, targets).every((action) => action.kind === "linked"));
  });

  it("parses multiline frontmatter, scans without hashing, mirrors, prunes stale links, and writes Antigravity skills.json", () => {
    const { home, root } = fresh();
    const master = join(home, "master-skills");
    const mirror = join(home, "local-cache-skills");
    const targets = skillTargets({}, home);

    const sDir = join(master, "multi");
    mkdirSync(sDir, { recursive: true });
    writeFileSync(
      join(sDir, "SKILL.md"),
      "---\nname: multi\ndescription: >-\n  First line\n  second line.\n---\nbody\n",
    );
    skill(master, "keep");

    const parsed = readFrontmatter(readFileSync(join(sDir, "SKILL.md"), "utf8"));
    assert.equal(parsed.description, "First line second line.");

    const fast = scanSkills(master, { includeHash: false });
    assert.equal(fast.length, 2);
    assert.ok(fast.every((s) => s.hash === ""));

    const mirrored1 = mirrorSkills(master, mirror);
    assert.deepEqual(mirrored1.copied, ["keep", "multi"]);
    assert.deepEqual(mirrored1.removed, []);

    const plan = planSync(root, targets, mirror);
    applySync(root, plan, { replace: false, sourceDir: mirror });

    // Remove "multi" from master, re-mirror, and prune stale links while keeping real local folders safe.
    rmSync(sDir, { recursive: true, force: true });
    const mirrored2 = mirrorSkills(master, mirror);
    assert.deepEqual(mirrored2.removed, ["multi"]);

    const claude = targets.find((t) => t.id === "claude")!.dir;
    skill(claude, "local-only-dir", "preserve me");
    const pruned = pruneStaleLinks(targets, new Set(["keep"]), [master, mirror]);
    assert.equal(pruned.length, 3);
    assert.ok(!existsSync(join(claude, "multi")));
    assert.ok(existsSync(join(claude, "local-only-dir", "SKILL.md")));

    const agJson = join(home, ".gemini", "config", "skills.json");
    writeAntigravitySkillsJson(agJson, mirror, ["keep"]);
    const written = JSON.parse(readFileSync(agJson, "utf8")) as {
      entries: { path: string; include_only: string[] }[];
    };
    assert.deepEqual(written.entries[0]!.include_only, ["keep"]);
    assert.ok(!written.entries[0]!.path.includes("\\"));
  });
});

describe("knowledge", () => {
  it("finds documents by every term, reads them, and refuses paths outside the library", () => {
    const { root } = fresh();
    mkdirSync(join(root, "knowledge"), { recursive: true });
    writeFileSync(
      join(root, "knowledge", "dft.md"),
      "# DFT 設定\nQuantum ESPRESSO の ecutwfc は 60 Ry\n",
    );
    writeFileSync(join(root, "knowledge", "other.md"), "# Other\nnothing\n");
    writeFileSync(join(root, "secret.txt"), "ecutwfc");

    const hits = search(root, "ecutwfc ESPRESSO");
    assert.deepEqual(
      hits.map((hit) => [hit.path, hit.title]),
      [["knowledge/dft.md", "DFT 設定"]],
    );
    assert.match(readDocument(root, "knowledge/dft.md"), /60 Ry/);
    assert.throws(() => readDocument(root, "secret.txt"));
    assert.throws(() => readDocument(root, "knowledge/../secret.txt"));
  });

  it("adds library entries without ever overwriting", () => {
    const { root } = fresh();
    const now = new Date("2026-12-05T00:00:00Z");
    const first = addToLibrary(root, { title: "結論: A/B", content: "one", tags: ["x"] }, now);
    const second = addToLibrary(root, { title: "結論: A/B", content: "two" }, now);
    assert.notEqual(first, second);
    assert.match(readDocument(root, first), /title: "結論: A\/B"[\s\S]*one/);
    assert.match(readDocument(root, second), /two/);
  });
});

describe("mcp server", () => {
  it("answers initialize, lists tools and runs a call", () => {
    const { root } = fresh();
    const init = handle(root, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18" },
    });
    assert.deepEqual(
      (init as { result: { serverInfo: { name: string } } }).result.serverInfo.name,
      "magi-library",
    );
    assert.equal(handle(root, { jsonrpc: "2.0", method: "notifications/initialized" }), undefined);

    const list = handle(root, { jsonrpc: "2.0", id: 2, method: "tools/list" }) as {
      result: { tools: { name: string }[] };
    };
    assert.deepEqual(
      list.result.tools.map((tool) => tool.name),
      ["knowledge_search", "knowledge_read", "knowledge_list", "library_add", "skills_list"],
    );

    const added = handle(root, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "library_add", arguments: { title: "note", content: "hello magi" } },
    }) as { result: { content: { text: string }[] } };
    assert.match(added.result.content[0]!.text, /library\//);

    const found = handle(root, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "knowledge_search", arguments: { query: "magi" } },
    }) as { result: { content: { text: string }[] } };
    assert.match(found.result.content[0]!.text, /hello magi/);

    const bad = handle(root, {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "knowledge_read", arguments: { path: "../../etc" } },
    }) as { result: { isError: boolean } };
    assert.equal(bad.result.isError, true);
  });
});

describe("env", () => {
  it("plans a missing env and refuses conflicting pins inside one env", () => {
    const { root } = fresh();
    const env = layout(root).env;
    mkdirSync(env, { recursive: true });
    writeFileSync(join(env, "a.txt"), "numpy==2.1\n# comment\nopentrons==9.0.0\n");
    writeFileSync(join(env, "b.txt"), "Opentrons==10.0.0 ; python_version>'3'\n");
    writeFileSync(
      layout(root).envs,
      JSON.stringify({
        envs: { ok: { requirements: ["a.txt"] }, clash: { requirements: ["a.txt", "b.txt"] } },
      }),
    );

    const ok = planEnv(root, "ok", "win32");
    assert.equal(ok.state, "missing");
    assert.deepEqual(ok.conflicts, []);
    assert.deepEqual(
      envCommands(ok, "win32").map((command) => command.slice(0, 3)),
      [
        ["uv", "venv", "--python"],
        ["uv", "pip", "install"],
      ],
    );
    assert.deepEqual(
      planEnv(root, "clash").conflicts.map((conflict) => conflict.name),
      ["opentrons"],
    );
    assert.throws(() => planEnv(root, "nope"));
  });
});

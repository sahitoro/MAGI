import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { search } from "../src/knowledge.ts";
import { handle } from "../src/mcpServer.ts";
import { decideProposal, listProposals } from "../src/proposals.ts";
import { activateSkill, adoptSkill } from "../src/skillVersions.ts";

function makeTempRoot(): string {
  return mkdtempSync(path.join(os.tmpdir(), "magi-self-improve-"));
}

describe("MAGI Hermes self-improvement pipeline", () => {
  it("isolates proposals until approved, blocks direct library_add for proposal authors, and promotes approved entries", () => {
    const root = makeTempRoot();
    try {
      const listRes = handle(
        root,
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        "hermes",
      ) as { result: { tools: Array<{ name: string }> } };
      const toolNames = listRes.result.tools.map((t) => t.name);
      assert.ok(toolNames.includes("knowledge_propose"));
      assert.ok(toolNames.includes("handoff_propose"));
      assert.ok(!toolNames.includes("library_add"));

      const proposeRes = handle(
        root,
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "knowledge_propose",
            arguments: {
              title: "Blocking Exec Guideline",
              source: "thread:hermes-1/turn:3",
              content: "Use run_blocking_command for long tests to avoid polling tokens.",
            },
          },
        },
        "hermes",
      ) as { result: { content: Array<{ text: string }> } };
      const { id } = JSON.parse(proposeRes.result.content[0]!.text) as { id: string };

      // Before approval, shared search must not expose the proposal.
      assert.equal(search(root, "run_blocking_command").length, 0);
      assert.equal(listProposals(root).length, 1);
      assert.equal(listProposals(root)[0]!.decided, false);

      // Human approval promotes the proposal to library/decision-<id>.md.
      decideProposal(root, id, {
        outcome: "approve",
        reviewer: "operator",
        verification: "verified-codex-ab",
      });
      const hits = search(root, "run_blocking_command");
      assert.equal(hits.length, 1);
      assert.match(hits[0]!.path, new RegExp(`library/decision-${id}\\.md$`));

      // Rejected proposals never enter shared library search.
      const rejectRes = handle(
        root,
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "knowledge_propose",
            arguments: {
              title: "Unverified Guess",
              source: "thread:hermes-2/turn:1",
              content: "unverified_secret_marker_999",
            },
          },
        },
        "hermes",
      ) as { result: { content: Array<{ text: string }> } };
      const { id: rejectedId } = JSON.parse(rejectRes.result.content[0]!.text) as { id: string };
      decideProposal(root, rejectedId, {
        outcome: "reject",
        reviewer: "operator",
        verification: "no-evidence",
      });
      assert.equal(search(root, "unverified_secret_marker_999").length, 0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("versions approved skills by SHA-256 and supports clean rollback to an earlier version", () => {
    const root = makeTempRoot();
    try {
      const candidatePath = path.join(root, "candidate-SKILL.md");
      const v1Content = [
        "---",
        "name: magi-blocking-exec",
        "description: Run long commands with run_blocking_command",
        "---",
        "",
        "Version 1 instructions.",
      ].join("\n");
      writeFileSync(candidatePath, v1Content, "utf8");
      const v1 = adoptSkill(root, candidatePath, {
        reviewer: "operator",
        verification: "unit-pass-v1",
      });

      const activeFile = path.join(root, "approved-skills", "magi-blocking-exec", "SKILL.md");
      assert.equal(readFileSync(activeFile, "utf8"), v1Content);

      const v2Content = v1Content.replace("Version 1 instructions.", "Version 2 instructions.");
      writeFileSync(candidatePath, v2Content, "utf8");
      const v2 = adoptSkill(root, candidatePath, {
        reviewer: "operator",
        verification: "unit-pass-v2",
      });
      assert.notEqual(v1.version, v2.version);
      assert.equal(readFileSync(activeFile, "utf8"), v2Content);

      // Rollback to v1 by SHA-256 hash.
      activateSkill(root, "magi-blocking-exec", v1.version);
      assert.equal(readFileSync(activeFile, "utf8"), v1Content);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("versions a whole skill folder and removes newer files on rollback", () => {
    const root = makeTempRoot();
    try {
      const source = path.join(root, "candidate");
      mkdirSync(path.join(source, "scripts"), { recursive: true });
      const skill = "---\nname: humanizer_academic\ndescription: Check prose\n---\nBody.\n";
      writeFileSync(path.join(source, "SKILL.md"), skill);
      writeFileSync(path.join(source, "scripts", "check.py"), "print(1)\n");
      const approval = { reviewer: "operator", verification: "unit" };
      const v1 = adoptSkill(root, source, approval);

      mkdirSync(path.join(source, "references"));
      writeFileSync(path.join(source, "references", "notes.md"), "new\n");
      writeFileSync(path.join(source, "scripts", "check.py"), "print(2)\n");
      const v2 = adoptSkill(root, source, approval);
      assert.notEqual(v1.version, v2.version, "a helper-only change is a new version");

      const active = path.join(root, "approved-skills", "humanizer_academic");
      assert.equal(readFileSync(path.join(active, "scripts", "check.py"), "utf8"), "print(2)\n");

      activateSkill(root, "humanizer_academic", v1.version);
      assert.equal(readFileSync(path.join(active, "scripts", "check.py"), "utf8"), "print(1)\n");
      assert.ok(!existsSync(path.join(active, "references", "notes.md")));
      assert.equal(readFileSync(path.join(active, "SKILL.md"), "utf8"), skill);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

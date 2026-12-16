import { randomUUID } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface KnowledgeProposal {
  readonly title: string;
  readonly content: string;
  readonly source: string;
  readonly author: string;
}

// Publish a complete file under a fresh name. A concurrent writer cannot replace it.
function publish(file: string, content: string): void {
  const temporary = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temporary, content, { flag: "wx" });
  try {
    linkSync(temporary, file);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EPERM") {
      writeFileSync(file, content, { flag: "wx" });
      return;
    }
    throw error;
  } finally {
    unlinkSync(temporary);
  }
}

export function proposeKnowledge(root: string, proposal: KnowledgeProposal): string {
  for (const value of Object.values(proposal)) {
    if (!value.trim()) throw new Error("Title, content, source and author are required.");
  }
  if (Buffer.byteLength(JSON.stringify(proposal)) > 100_000) {
    throw new Error("Proposal exceeds 100,000 bytes.");
  }
  const id = randomUUID();
  const directory = join(root, "proposals");
  mkdirSync(directory, { recursive: true });
  publish(join(directory, `${id}.json`), JSON.stringify({ ...proposal, createdAt: new Date().toISOString() }));
  return id;
}

export function listProposals(root: string) {
  const directory = join(root, "proposals");
  return existsSync(directory)
    ? readdirSync(directory).flatMap((file) => {
        if (!/^[0-9a-f-]{36}\.json$/.test(file)) return [];
        const id = file.slice(0, -5);
        try {
          return [{
            id,
            proposal: JSON.parse(readFileSync(join(directory, file), "utf8")),
            decided: existsSync(join(directory, `${id}.decision`)),
          }];
        } catch (error) {
          if (error instanceof SyntaxError) return [];
          throw error;
        }
      })
    : [];
}

export function decideProposal(
  root: string,
  id: string,
  decision: { outcome: "approve" | "reject"; reviewer: string; verification: string },
): void {
  if (!/^[0-9a-f-]{36}$/.test(id) || !decision.reviewer.trim() || !decision.verification.trim()) {
    throw new Error("Proposal ID, reviewer and verification are required.");
  }
  const directory = join(root, "proposals");
  const proposal = JSON.parse(readFileSync(join(directory, `${id}.json`), "utf8"));
  const recordPath = join(directory, `${id}.decision`);
  try {
    publish(recordPath, JSON.stringify({ ...decision, decidedAt: new Date().toISOString() }));
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error;
  }
  const record = JSON.parse(readFileSync(recordPath, "utf8"));
  if (record.outcome !== decision.outcome || record.reviewer !== decision.reviewer ||
      record.verification !== decision.verification) {
    throw new Error("This proposal already has a different decision.");
  }
  if (record.outcome === "reject") return;
  const directoryForLibrary = join(root, "library");
  mkdirSync(directoryForLibrary, { recursive: true });
  const doc = join(directoryForLibrary, `decision-${id}.md`);
  const fields = {
    title: proposal.title,
    source: proposal.source,
    proposed_by: proposal.author,
    approved_by: record.reviewer,
    verification: record.verification,
    version: id,
    created: record.decidedAt,
  };
  const metadata = Object.entries(fields).map(([name, value]) => `${name}: ${JSON.stringify(value)}`);
  const body = ["---", ...metadata, "---", "", proposal.content, ""].join("\n");
  try {
    publish(doc, body);
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST" ||
        readFileSync(doc, "utf8") !== body) throw error;
  }
}

// @effect-diagnostics nodeBuiltinImport:off
import { AuthOrchestrationReadScope } from "@t3tools/contracts";
import { parse } from "yaml";
import { authenticateRawRouteWithScope } from "./http.ts";
import { existsSync, realpathSync, statSync, readdirSync, readFileSync } from "node:fs";
import os from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import * as Effect from "effect/Effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import * as ServerConfig from "./config.ts";

interface MagiDocSummary {
  readonly path: string;
  readonly title: string;
  readonly excerpt: string;
}

interface MagiProposalSummary {
  readonly id: string;
  readonly title: string;
  readonly source: string;
  readonly author: string;
  readonly createdAt: string;
  readonly status: string;
}

interface MagiSkillSummary {
  readonly name: string;
  readonly description: string;
}

function firstTitleAndExcerpt(content: string, fallback: string): { title: string; excerpt: string } {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  let title = fallback;
  let inFrontmatter = false;
  const bodyLines: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]?.trim() ?? "";
    if (i === 0 && line === "---") {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (line === "---") inFrontmatter = false;
      continue;
    }
    if (!line) continue;
    if (line.startsWith("# ") && title === fallback) {
      title = line.slice(2).trim() || fallback;
      continue;
    }
    bodyLines.push(line.replace(/^#+\s*/, ""));
    if (bodyLines.length >= 2) break;
  }

  const excerpt = bodyLines.join(" ").slice(0, 180);
  return { title, excerpt };
}

function scanMarkdownDir(root: string, subDir: "knowledge" | "library"): MagiDocSummary[] {
  const target = path.join(root, subDir);
  if (!existsSync(target)) return [];
  const results: MagiDocSummary[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
        try {
          const content = readFileSync(full, "utf8");
          const rel = path.relative(root, full).replace(/\\/g, "/");
          const { title, excerpt } = firstTitleAndExcerpt(content, entry.name.replace(/\.md$/i, ""));
          results.push({ path: rel, title, excerpt });
        } catch {
          // Ignore unreadable entry.
        }
      }
    }
  };
  walk(target);
  return results.sort((a, b) => a.path.localeCompare(b.path));
}

function scanProposals(root: string): MagiProposalSummary[] {
  const dir = path.join(root, "proposals");
  if (!existsSync(dir)) return [];
  const items: MagiProposalSummary[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    try {
      const id = entry.name.replace(/\.json$/, "");
      const raw = JSON.parse(readFileSync(path.join(dir, entry.name), "utf8")) as Record<string, unknown>;
      const decisionPath = path.join(dir, `${id}.decision`);
      let status = "pending";
      if (existsSync(decisionPath)) {
        const decision = JSON.parse(readFileSync(decisionPath, "utf8")) as Record<string, unknown>;
        status = decision.outcome === "approve" ? "approved" : decision.outcome === "reject" ? "rejected" : "decided";
      }
      items.push({
        id,
        title: String(raw.title ?? "(無題)"),
        source: String(raw.source ?? ""),
        author: String(raw.author ?? ""),
        createdAt: String(raw.createdAt ?? ""),
        status,
      });
    } catch {
      // Ignore malformed proposal file.
    }
  }
  return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function scanSkills(candidates: string[]): MagiSkillSummary[] {
  const seen = new Set<string>();
  const skills: MagiSkillSummary[] = [];
  for (const dir of candidates) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (seen.has(entry.name)) continue;
      try {
        const folder = realpathSync(path.join(dir, entry.name));
        if (!statSync(folder).isDirectory()) continue;
        const raw = readFileSync(path.join(folder, "SKILL.md"), "utf8");
        const header = raw.match(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)(?<=\n)---[ \t]*(?:\r?\n|$)/)?.[1];
        let description = "";
        try {
          const metadata = header ? parse(header) as { description?: unknown } | null : null;
          if (typeof metadata?.description === "string") description = metadata.description.trim();
        } catch {
          description = header?.match(/^description:[ \t]*(.+)$/m)?.[1]?.trim() ?? "";
        }
        seen.add(entry.name);
        skills.push({ name: entry.name, description });
      } catch {
        // Ignore inaccessible or broken junctions.
      }
    }
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name));
}

function vaultDocs(file: string): MagiDocSummary[] {
  if (!existsSync(file)) return [];
  try {
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      return db.prepare(
        "SELECT path, title, substr(body, 1, 180) AS excerpt FROM docs WHERE visibility != 'private' ORDER BY path",
      ).all().map(row => ({
        path: String(row.path).replaceAll("\\", "/"),
        title: String(row.title || row.path),
        excerpt: String(row.excerpt ?? ""),
      }));
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

export function readMagiLibrary(baseDir: string, home: string, override?: string) {
  const roots = [...new Set([
    ...(override?.trim() ? [path.resolve(override.trim())] : []),
    path.join(baseDir, "project-library"),
    path.join(home, "MAGI-library"),
  ])];
  const cache = path.join(baseDir, "caches", "skills");
  const index = path.join(baseDir, "memory-archive", "memory-fts5.sqlite");
  const docs = new Map<string, MagiDocSummary>();
  const proposals = new Map<string, MagiProposalSummary>();
  for (const root of roots) {
    for (const sub of ["knowledge", "library"] as const) {
      for (const doc of scanMarkdownDir(root, sub)) {
        if (!docs.has(doc.path)) docs.set(doc.path, doc);
      }
    }
    for (const item of scanProposals(root)) {
      if (!proposals.has(item.id)) proposals.set(item.id, item);
    }
  }
  for (const doc of vaultDocs(index)) {
    if (!docs.has(doc.path)) docs.set(doc.path, doc);
  }
  const all = [...docs.values()];
  return {
    root: roots.find(existsSync) ?? path.join(home, "MAGI-library"),
    exists: [...roots, cache, index].some(existsSync),
    knowledge: all.filter(doc => !doc.path.startsWith("library/")),
    library: all.filter(doc => doc.path.startsWith("library/")),
    proposals: [...proposals.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    approvedSkills: scanSkills([
      ...roots.slice(0, -1).map(root => path.join(root, "skills")),
      cache,
      path.join(home, "MAGI-library", "skills"),
      ...roots.map(root => path.join(root, "approved-skills")),
    ]),
  };
}

function configuredLibrary(baseDir: string) {
  return readMagiLibrary(baseDir, os.homedir(), process.env.MAGI_LIBRARY_ROOT);
}

export const layerMagiLibraryRoute = HttpRouter.add(
  "GET",
  "/api/magi/library",
  Effect.gen(function* () {
    yield* authenticateRawRouteWithScope(AuthOrchestrationReadScope);
    const config = yield* ServerConfig.ServerConfig;
    const payload = configuredLibrary(config.baseDir);
    return HttpServerResponse.jsonUnsafe(payload);
  }),
);

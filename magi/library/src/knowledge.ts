import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";

import { layout } from "./paths.ts";
import { scanSkills } from "./skills.ts";

const TEXT = new Set([".md", ".txt", ".json", ".yaml", ".yml", ".csv"]);
const MAX_READ_BYTES = 200_000;
const AREAS = ["knowledge", "library"] as const;

export interface Document {
  readonly path: string;
  readonly title: string;
}

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile() && TEXT.has(extname(entry.name).toLowerCase())) out.push(full);
  }
  return out;
}

const toRelative = (root: string, full: string) => relative(root, full).split(sep).join("/");

function titleOf(contents: string, fallback: string): string {
  const header = /^\uFEFF?---\r?\n([\s\S]*?)^---[ \t]*\r?$/m.exec(contents);
  const meta = header?.index === 0
    ? /^title:[ \t]*(.+)$/m.exec(header[1]!)?.[1]?.trim().replace(/^(["'])(.*)\1$/, "$2")
    : undefined;
  return meta ?? /^#\s+(.+)$/m.exec(contents)?.[1]?.trim() ?? fallback;
}

export function listDocuments(root: string, area: (typeof AREAS)[number]): Document[] {
  return walk(layout(root)[area]).map((full) => ({
    path: toRelative(root, full),
    title: titleOf(readFileSync(full, "utf8"), toRelative(root, full)),
  }));
}

export interface SearchHit {
  readonly path: string;
  readonly title: string;
  readonly score: number;
  readonly lines: { line: number; text: string }[];
}

/** Plain term matching: every term must appear somewhere in the document. */
export function search(root: string, query: string, limit = 10): SearchHit[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];
  const hits: SearchHit[] = [];
  for (const area of AREAS) {
    for (const full of walk(layout(root)[area])) {
      const contents = readFileSync(full, "utf8");
      const lower = contents.toLowerCase();
      if (!terms.every((term) => lower.includes(term))) continue;
      const lines = contents.split(/\r?\n/);
      const matching = lines
        .map((text, index) => ({ line: index + 1, text }))
        .filter(({ text }) => terms.some((term) => text.toLowerCase().includes(term)));
      const path = toRelative(root, full);
      hits.push({
        path,
        title: titleOf(contents, path),
        score: matching.length,
        lines: matching.slice(0, 5).map(({ line, text }) => ({ line, text: text.slice(0, 300) })),
      });
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Reads a document by its library-relative path; only knowledge/ and library/ are reachable. */
export function readDocument(root: string, path: string): string {
  const requested = resolve(root, path);
  if (!existsSync(requested)) throw new Error(`見つかりません: ${path}`);
  const full = realpathSync(requested);
  const allowed = AREAS.some((area) => {
    const dir = layout(root)[area];
    if (!existsSync(dir)) return false;
    return full.toLowerCase().startsWith((realpathSync(dir) + sep).toLowerCase());
  });
  if (!allowed) throw new Error("knowledge/ か library/ の中のパスを指定してください。");
  if (!statSync(full).isFile()) throw new Error(`見つかりません: ${path}`);
  if (statSync(full).size > MAX_READ_BYTES) {
    throw new Error(`大きすぎます（上限 ${MAX_READ_BYTES} バイト）: ${path}`);
  }
  return readFileSync(full, "utf8");
}

function slug(title: string): string {
  const cleaned = title
    .normalize("NFKC")
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, "")
    .replace(/\s+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 60);
  return cleaned.length > 0 ? cleaned : "entry";
}

/** Append-only: a new file every time, never an overwrite. */
export function addToLibrary(
  root: string,
  entry: { title: string; content: string; source?: string; tags?: string[] },
  now = new Date(),
): string {
  const dir = layout(root).library;
  mkdirSync(dir, { recursive: true });
  const day = now.toISOString().slice(0, 10).replace(/-/g, "");
  const base = `${day}-${slug(entry.title)}`;
  let name = `${base}.md`;
  for (let n = 2; existsSync(join(dir, name)); n++) name = `${base}-${n}.md`;
  const yamlString = (value: string) => JSON.stringify(value);
  const header = [
    "---",
    `title: ${yamlString(entry.title)}`,
    `created: ${now.toISOString()}`,
    ...(entry.source ? [`source: ${yamlString(entry.source)}`] : []),
    ...(entry.tags?.length ? [`tags: [${entry.tags.map(yamlString).join(", ")}]`] : []),
    "---",
    "",
  ].join("\n");
  writeFileSync(join(dir, name), `${header}${entry.content}\n`, { flag: "wx" });
  return `library/${name}`;
}

let extraSkillDirs: string[] = [];

/** Extra read-only skill folders (e.g. the shared Library) listed by skills_list. */
export function setExtraSkillDirs(dirs: readonly string[]) {
  extraSkillDirs = dirs.map((dir) => resolve(dir));
}

export function listLibrarySkills(root: string) {
  const seen = new Set<string>();
  const result: { name: string; description: string }[] = [];
  for (const dir of [layout(root).skills, join(root, "approved-skills"), ...extraSkillDirs]) {
    for (const { name, description } of scanSkills(dir, { includeHash: false })) {
      if (seen.has(name)) continue;
      seen.add(name);
      result.push({ name, description });
    }
  }
  return result;
}

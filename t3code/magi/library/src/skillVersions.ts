import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { readFrontmatter } from "./skills.ts";

const SKIPPED = new Set([".git", "node_modules", "__pycache__", ".venv"]);

/** Relative POSIX path -> base64 contents, for a skill that ships more than SKILL.md. */
type Files = Record<string, string>;

function skillLocations(root: string, name: string) {
  if (!/^[a-z0-9][a-z0-9_-]{0,79}$/.test(name)) throw new Error("Invalid skill name.");
  return {
    versions: join(root, "skill-versions", name),
    active: join(root, "approved-skills", name),
  };
}

function readTree(dir: string, prefix = "", files: Files = {}): Files {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIPPED.has(entry.name)) continue;
    const full = join(dir, entry.name);
    // A link could pull files from outside the reviewed folder into an approved version.
    if (entry.isSymbolicLink()) throw new Error(`Skill folders cannot contain links: ${full}`);
    if (entry.isDirectory()) readTree(full, `${prefix}${entry.name}/`, files);
    else files[`${prefix}${entry.name}`] = readFileSync(full).toString("base64");
  }
  return files;
}

function treeHash(files: Files): string {
  const hash = createHash("sha256");
  for (const path of Object.keys(files).sort()) {
    hash.update(path).update("\0").update(Buffer.from(files[path]!, "base64")).update("\0");
  }
  return hash.digest("hex");
}

const contentHash = (content: string) => createHash("sha256").update(content).digest("hex");

/** `source` is either a SKILL.md file or a whole skill folder (references/, scripts/, ...). */
export function adoptSkill(
  root: string,
  source: string,
  approval: { reviewer: string; verification: string },
) {
  const isFolder = statSync(source).isDirectory();
  const files = isFolder ? readTree(source) : undefined;
  const content = readFileSync(isFolder ? join(source, "SKILL.md") : source, "utf8");
  const { name, description } = readFrontmatter(content);
  if (!name || !description || !approval.reviewer.trim() || !approval.verification.trim()) {
    throw new Error("Skill front matter, reviewer and verification are required.");
  }
  const { versions } = skillLocations(root, name);
  const version = files ? treeHash(files) : contentHash(content);
  mkdirSync(versions, { recursive: true });
  const path = join(versions, `${version}.json`);
  if (!existsSync(path)) {
    const stored = files ? { files } : { content };
    writeFileSync(path, JSON.stringify({ ...stored, source, ...approval, at: new Date().toISOString() }), {
      flag: "wx",
    });
  }
  activateSkill(root, name, version);
  return { name, version };
}

export function activateSkill(root: string, name: string, version: string) {
  if (!/^[a-f0-9]{64}$/.test(version)) throw new Error("Invalid skill version.");
  const { versions, active } = skillLocations(root, name);
  const record = JSON.parse(readFileSync(join(versions, `${version}.json`), "utf8"));
  let files: Files;
  if (record.files && typeof record.files === "object" && treeHash(record.files) === version) {
    files = record.files;
  } else if (typeof record.content === "string" && contentHash(record.content) === version) {
    files = { "SKILL.md": Buffer.from(record.content).toString("base64") };
  } else {
    throw new Error("Skill version contents have changed.");
  }

  // Build the whole version beside the active folder, then swap, so a rollback also removes
  // files that only the newer version had.
  const parent = dirname(active);
  const staging = join(parent, `.${name}-${randomUUID()}.new`);
  const previous = join(parent, `.${name}-${randomUUID()}.old`);
  for (const [path, data] of Object.entries(files)) {
    if (path.split("/").some((part) => part === "" || part === "." || part === "..") || /[\\:]/.test(path)) {
      throw new Error("Invalid file path in skill version.");
    }
    const destination = join(staging, path);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, Buffer.from(data, "base64"), { flag: "wx" });
  }
  const replacing = existsSync(active);
  try {
    if (replacing) renameSync(active, previous);
    try {
      renameSync(staging, active);
    } catch (error) {
      if (replacing) renameSync(previous, active);
      throw error;
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  rmSync(previous, { recursive: true, force: true });
}

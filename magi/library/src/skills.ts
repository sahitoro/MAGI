import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

import { layout, type SkillTarget } from "./paths.ts";

const SKIPPED = new Set([".git", "node_modules", "__pycache__", ".venv"]);
export const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

export interface SkillVariant {
  readonly name: string;
  readonly description: string;
  readonly dir: string;
  readonly realDir: string;
  readonly hash: string;
}

export function readFrontmatter(contents: string): { name?: string; description?: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(contents);
  if (!match) return {};
  const body = match[1] ?? "";
  const field = (key: string) => {
    const lineMatch = new RegExp(`^${key}:[ \\t]*(.*)$`, "m").exec(body);
    if (!lineMatch) return undefined;
    const raw = (lineMatch[1] ?? "").trim();
    if (raw === ">" || raw === ">-" || raw === "|" || raw === "|-") {
      const rest = body.slice(lineMatch.index + lineMatch[0].length).split(/\r?\n/);
      const collected: string[] = [];
      for (const line of rest) {
        if (/^[ \t]+/.test(line)) collected.push(line.trim());
        else if (line.trim() === "") continue;
        else break;
      }
      const joined = collected.join(" ").trim();
      return joined || undefined;
    }
    const value = raw.replace(/^(["'])(.*)\1$/, "$2");
    return value ? value : undefined;
  };
  return { name: field("name"), description: field("description") };
}

/** Content hash of a skill folder, independent of where it lives. */
export function hashSkill(dir: string): string {
  const hash = createHash("sha256");
  const visited = new Set<string>();
  const walk = (current: string) => {
    const key = realpathSync(current);
    if (visited.has(key)) return;
    visited.add(key);
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    )) {
      if (SKIPPED.has(entry.name)) continue;
      const full = join(current, entry.name);
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) {
        let target: string;
        try { target = realpathSync(full); } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ELOOP") continue;
          throw error;
        }
        if (lstatSync(target).isDirectory()) walk(target);
        else hashFile(full, target);
      } else if (stat.isDirectory()) walk(full);
      else if (stat.isFile()) hashFile(full, full);
    }
  };
  const hashFile = (shown: string, actual: string) => {
    hash.update(relative(dir, shown).split(sep).join("/"));
    hash.update("\0");
    hash.update(readFileSync(actual));
    hash.update("\0");
  };
  walk(dir);
  return hash.digest("hex");
}

/** Direct children holding a SKILL.md. Dot folders (e.g. Codex's `.system`) are left to the agent. */
export function scanSkills(
  sourceDir: string,
  options: { includeHash?: boolean } = {},
): SkillVariant[] {
  const includeHash = options.includeHash ?? true;
  if (!existsSync(sourceDir)) return [];
  const found: SkillVariant[] = [];
  for (const entry of readdirSync(sourceDir)) {
    if (entry.startsWith(".")) continue;
    const dir = join(sourceDir, entry);
    let realDir: string;
    try {
      realDir = realpathSync(dir);
      if (!lstatSync(realDir).isDirectory()) continue;
    } catch {
      continue;
    }
    const skillFile = join(realDir, "SKILL.md");
    if (!existsSync(skillFile)) continue;
    const meta = readFrontmatter(readFileSync(skillFile, "utf8"));
    found.push({
      name: meta.name ?? entry,
      description: meta.description ?? "",
      dir,
      realDir,
      hash: includeHash ? hashSkill(realDir) : "",
    });
  }
  return found;
}

export interface SkillGroup {
  readonly name: string;
  /** One entry per distinct content; links to the same folder count once. */
  readonly variants: SkillVariant[];
}

export function groupSkills(sources: readonly string[]): SkillGroup[] {
  const byName = new Map<string, SkillVariant[]>();
  for (const source of sources) {
    for (const variant of scanSkills(source)) {
      const list = byName.get(variant.name) ?? [];
      if (!list.some((known) => known.hash === variant.hash)) list.push(variant);
      byName.set(variant.name, list);
    }
  }
  return [...byName.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([name, variants]) => ({ name, variants }));
}

/** `name -> chosen source dir`, or `"skip"` to leave a skill out of the library. */
export type Resolutions = Record<string, string>;

export function readResolutions(root: string): Resolutions {
  const file = layout(root).resolutions;
  if (!existsSync(file)) return {};
  return JSON.parse(readFileSync(file, "utf8")) as Resolutions;
}

export interface LockEntry {
  readonly source: string;
  readonly hash: string;
  readonly importedAt: string;
}

export function readLock(root: string): Record<string, LockEntry> {
  const file = layout(root).skillsLock;
  if (!existsSync(file)) return {};
  return JSON.parse(readFileSync(file, "utf8")) as Record<string, LockEntry>;
}

export type ImportAction =
  | { kind: "import"; name: string; from: string }
  | { kind: "present"; name: string }
  | { kind: "skip"; name: string }
  | { kind: "conflict"; name: string; candidates: string[] };

export function planImport(root: string, sources: readonly string[]): ImportAction[] {
  const { skills } = layout(root);
  const resolutions = readResolutions(root);
  const canonical = resolve(skills);
  return groupSkills(sources.filter((source) => resolve(source) !== canonical)).map(
    ({ name, variants }): ImportAction => {
      if (!SAFE_NAME.test(name)) return { kind: "skip", name };
      if (existsSync(join(skills, name))) return { kind: "present", name };
      const chosen = resolutions[name];
      if (chosen === "skip") return { kind: "skip", name };
      if (chosen !== undefined) {
        const match = variants.find(
          (variant) =>
            resolve(variant.dir) === resolve(chosen) || variant.realDir === resolve(chosen),
        );
        if (!match) {
          return { kind: "conflict", name, candidates: variants.map((variant) => variant.dir) };
        }
        return { kind: "import", name, from: match.realDir };
      }
      if (variants.length === 1) return { kind: "import", name, from: variants[0]!.realDir };
      return { kind: "conflict", name, candidates: variants.map((variant) => variant.dir) };
    },
  );
}

/** Copies into the library. Sources are never changed. */
export function applyImport(root: string, actions: readonly ImportAction[], now = new Date()) {
  const { skills, skillsLock } = layout(root);
  mkdirSync(skills, { recursive: true });
  const lock = readLock(root);
  for (const action of actions) {
    if (action.kind !== "import") continue;
    const destination = join(skills, action.name);
    cpSync(action.from, destination, {
      recursive: true,
      dereference: true,
      filter: (path) => !SKIPPED.has(path.split(/[\\/]/).pop() ?? ""),
    });
    lock[action.name] = {
      source: action.from,
      hash: hashSkill(destination),
      importedAt: now.toISOString(),
    };
  }
  writeFileSync(skillsLock, `${JSON.stringify(lock, null, 2)}\n`);
}

export type SyncAction = { sourceDir: string } & (
  | { kind: "link"; target: SkillTarget["id"]; name: string; path: string }
  | { kind: "linked"; target: SkillTarget["id"]; name: string; path: string }
  | {
      kind: "blocked";
      target: SkillTarget["id"];
      name: string;
      path: string;
      existing: "folder" | "other-link";
      sameContent: boolean;
    });

function linkTarget(path: string): string | undefined {
  try {
    if (!lstatSync(path).isSymbolicLink()) return undefined;
    return resolve(path, "..", readlinkSync(path));
  } catch {
    return undefined;
  }
}

function sameFolder(a: string, b: string): boolean {
  try {
    return realpathSync(a).toLowerCase() === realpathSync(b).toLowerCase();
  } catch {
    return false;
  }
}

/** What linking every library skill into each agent's skills folder would do. */
export function planSync(
  root: string,
  targets: readonly SkillTarget[],
  sourceDir = layout(root).skills,
  options: { skipBlockedHash?: boolean } = {},
): SyncAction[] {
  const actions: SyncAction[] = [];
  const library = scanSkills(sourceDir, { includeHash: !options.skipBlockedHash });
  for (const target of targets) {
    for (const skill of library) {
      if (!SAFE_NAME.test(skill.name)) continue;
      const path = join(target.dir, skill.name);
      const exists = existsSync(path) || linkTarget(path) !== undefined;
      if (!exists) {
        actions.push({ kind: "link", sourceDir: skill.realDir, target: target.id, name: skill.name, path });
      } else if (sameFolder(path, skill.realDir)) {
        actions.push({ kind: "linked", sourceDir: skill.realDir, target: target.id, name: skill.name, path });
      } else {
        let sameContent = false;
        if (!options.skipBlockedHash) {
          try {
            sameContent = hashSkill(realpathSync(path)) === skill.hash;
          } catch {}
        }
        actions.push({
          kind: "blocked",
          sourceDir: skill.realDir, target: target.id,
          name: skill.name,
          path,
          existing: linkTarget(path) === undefined ? "folder" : "other-link",
          sameContent,
        });
      }
    }
  }
  return actions;
}

/**
 * Creates the planned links. A blocked entry is replaced only with `replace`, and then moved
 * into the library's backups folder, never deleted.
 */
export function applySync(
  root: string,
  actions: readonly SyncAction[],
  options: { replace: boolean; now?: Date; sourceDir?: string },
): { linked: string[]; backedUp: string[] } {
  const { backups } = layout(root);
  const stamp = (options.now ?? new Date()).toISOString().replace(/[:.]/g, "-");
  const linked: string[] = [];
  const backedUp: string[] = [];
  for (const action of actions) {
    if (action.kind === "linked") continue;
    if (action.kind === "blocked") {
      if (!options.replace) continue;
      const backup = join(backups, stamp, action.target, action.name);
      mkdirSync(join(backup, ".."), { recursive: true });
      try {
        renameSync(action.path, backup);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
        cpSync(action.path, backup, { recursive: true, verbatimSymlinks: true, force: false, errorOnExist: true });
        rmSync(action.path, { recursive: true });
      }
      backedUp.push(backup);
    }
    mkdirSync(join(action.path, ".."), { recursive: true });
    symlinkSync(action.sourceDir, action.path, "junction");
    linked.push(action.path);
  }
  return { linked, backedUp };
}

/**
 * Mirrors valid skill folders from a canonical master directory (e.g., Google Drive)
 * into a fast local SSD cache directory, pruning removed skills.
 * On Windows, uses multithreaded incremental `robocopy /MIR` for fast cloud-drive sync.
 */
export function mirrorSkills(
  sourceDir: string,
  mirrorDir: string,
): { copied: string[]; removed: string[] } {
  mkdirSync(mirrorDir, { recursive: true });
  const before = new Set(readdirSync(mirrorDir).filter((e) => !e.startsWith(".")));

  if (process.platform === "win32") {
    const res = spawnSync(
      "robocopy.exe",
      [
        resolve(sourceDir),
        resolve(mirrorDir),
        "/MIR",
        "/MT:16",
        "/XD",
        ".git",
        "node_modules",
        "__pycache__",
        ".venv",
        "/R:1",
        "/W:1",
        "/NFL",
        "/NDL",
        "/NJH",
        "/NJS",
        "/NP",
      ],
      { stdio: "pipe", windowsHide: true },
    );
    // Robocopy exit codes 0-7 indicate success (with or without changes); >= 8 is an error.
    if (res.error || (res.status !== null && res.status >= 8)) {
      throw new Error(
        `robocopy failed (status=${res.status}): ${res.stderr?.toString("utf8") || res.error?.message || ""}`,
      );
    }
    const after = new Set(
      scanSkills(mirrorDir, { includeHash: false }).map(
        (s) => s.dir.split(/[\\/]/).pop() ?? s.name,
      ),
    );
    const removed = [...before].filter((e) => !after.has(e)).sort();
    return { copied: [...after].sort(), removed };
  }

  const sourceSkills = scanSkills(sourceDir, { includeHash: false });
  const activeFolders = new Set<string>();
  const copied: string[] = [];
  for (const skill of sourceSkills) {
    const folderName = skill.dir.split(/[\\/]/).pop() ?? skill.name;
    if (!SAFE_NAME.test(folderName)) continue;
    activeFolders.add(folderName);
    const dst = join(mirrorDir, folderName);
    if (existsSync(dst)) rmSync(dst, { recursive: true, force: true });
    cpSync(skill.realDir, dst, {
      recursive: true,
      dereference: true,
      filter: (p) => !SKIPPED.has(p.split(/[\\/]/).pop() ?? ""),
    });
    copied.push(folderName);
  }
  const removed: string[] = [];
  for (const entry of readdirSync(mirrorDir)) {
    if (entry.startsWith(".") || activeFolders.has(entry)) continue;
    rmSync(join(mirrorDir, entry), { recursive: true, force: true });
    removed.push(entry);
  }
  return { copied: copied.sort(), removed: removed.sort() };
}

/**
 * Removes stale or broken symlinks/junctions inside target skill folders that point to
 * managed roots (or are dangling) and are no longer in `activeNames`. Never removes real folders.
 */
export function pruneStaleLinks(
  targets: readonly SkillTarget[],
  activeNames: ReadonlySet<string>,
  managedRoots: readonly string[],
): string[] {
  const normalizedRoots = managedRoots.map((r) => resolve(r).toLowerCase());
  const removed: string[] = [];
  for (const target of targets) {
    if (!existsSync(target.dir)) continue;
    for (const entry of readdirSync(target.dir)) {
      if (entry.startsWith(".") || activeNames.has(entry)) continue;
      const full = join(target.dir, entry);
      let isLink = false;
      try {
        isLink = lstatSync(full).isSymbolicLink();
      } catch {
        continue;
      }
      if (!isLink) continue;
      let targetPath: string | undefined;
      try {
        const raw = readlinkSync(full).replace(/^\\\\\?\\/, "");
        targetPath = resolve(dirname(full), raw);
      } catch {
        targetPath = undefined;
      }
      const dangling = !targetPath || !existsSync(targetPath);
      const underManaged =
        targetPath !== undefined &&
        normalizedRoots.some((root) => {
          const lower = targetPath.toLowerCase();
          return lower === root || lower.startsWith(`${root}${sep}`);
        });
      if (dangling || underManaged) {
        unlinkSync(full);
        removed.push(full);
      }
    }
  }
  return removed;
}

/** Writes Antigravity's `~/.gemini/config/skills.json` manifest for a real-folder skill directory. */
export function writeAntigravitySkillsJson(
  configPath: string,
  sourceDir: string,
  activeNames: readonly string[],
): void {
  mkdirSync(dirname(configPath), { recursive: true });
  const payload = {
    entries: [
      {
        path: resolve(sourceDir).split("\\").join("/"),
        include_only: [...activeNames].sort(),
      },
    ],
  };
  writeFileSync(configPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

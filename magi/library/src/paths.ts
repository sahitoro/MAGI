import { homedir } from "node:os";
import { join, resolve } from "node:path";

export type Env = Record<string, string | undefined>;

/** Where the single source of truth lives. */
export function libraryRoot(env: Env = process.env, home = homedir()): string {
  const configured = env.MAGI_LIBRARY_ROOT?.trim();
  return resolve(configured && configured.length > 0 ? configured : join(home, "MAGI-library"));
}

export interface SkillTarget {
  readonly id: "claude" | "codex" | "antigravity";
  readonly dir: string;
}

/** The folders each agent reads user-level skills from (as T3 Code's drivers resolve them). */
export function skillTargets(env: Env = process.env, home = homedir()): SkillTarget[] {
  const claudeHome = env.CLAUDE_CONFIG_DIR?.trim() || join(home, ".claude");
  const codexHome = env.CODEX_HOME?.trim() || join(home, ".codex");
  const geminiHome = env.GEMINI_HOME?.trim() || join(home, ".gemini");
  return [
    { id: "claude", dir: resolve(claudeHome, "skills") },
    { id: "codex", dir: resolve(codexHome, "skills") },
    { id: "antigravity", dir: resolve(geminiHome, "config", "skills") },
  ];
}

/** Folders that may already hold skills and are read when importing into the library. */
export function skillSources(env: Env = process.env, home = homedir()): string[] {
  const geminiHome = env.GEMINI_HOME?.trim() || join(home, ".gemini");
  return [
    ...skillTargets(env, home).map((target) => target.dir),
    resolve(home, ".agents", "skills"),
    resolve(geminiHome, "antigravity-cli", "skills"),
  ];
}

export function layout(root: string) {
  return {
    root,
    skills: join(root, "skills"),
    skillsLock: join(root, "skills.lock.json"),
    resolutions: join(root, "skills.resolutions.json"),
    knowledge: join(root, "knowledge"),
    library: join(root, "library"),
    env: join(root, "env"),
    envs: join(root, "env", "envs.json"),
    venvs: join(root, "env", "venvs"),
    backups: join(root, "backups"),
  };
}

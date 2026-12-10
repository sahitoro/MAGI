import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { layout } from "./paths.ts";

export interface EnvSpec {
  readonly python?: string;
  /** Paths relative to the library's env/ folder, or absolute. */
  readonly requirements: string[];
}

export function readEnvs(root: string): Record<string, EnvSpec> {
  const file = layout(root).envs;
  if (!existsSync(file)) return {};
  const parsed = JSON.parse(readFileSync(file, "utf8")) as { envs?: Record<string, EnvSpec> };
  return parsed.envs ?? {};
}

export interface Requirement {
  readonly name: string;
  readonly spec: string;
  readonly file: string;
}

const normalize = (name: string) => name.toLowerCase().replace(/[-_.]+/g, "-");

export function parseRequirements(file: string): Requirement[] {
  const result: Requirement[] = [];
  for (const raw of readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, "").trim();
    if (line.length === 0 || line.startsWith("#") || line.startsWith("-")) continue;
    const match = /^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?\s*(.*)$/.exec(line);
    if (!match) continue;
    result.push({ name: normalize(match[1]!), spec: (match[3] ?? "").replace(/\s+/g, ""), file });
  }
  return result;
}

export interface EnvPlan {
  readonly name: string;
  readonly python: string;
  readonly venv: string;
  readonly files: string[];
  readonly missingFiles: string[];
  readonly conflicts: { name: string; specs: Requirement[] }[];
  readonly state: "missing" | "stale" | "ready";
}

export function venvPython(venv: string, platform = process.platform): string {
  return platform === "win32" ? join(venv, "Scripts", "python.exe") : join(venv, "bin", "python");
}

const STAMP = ".magi-requirements.sha256";

function requirementsHash(files: readonly string[]): string {
  const hash = createHash("sha256");
  for (const file of files) hash.update(file).update("\0").update(readFileSync(file)).update("\0");
  return hash.digest("hex");
}

export function planEnv(root: string, name: string, platform = process.platform): EnvPlan {
  const spec = readEnvs(root)[name];
  if (!spec) throw new Error(`env/envs.json に環境 "${name}" がありません。`);
  const paths = layout(root);
  const files = spec.requirements.map((file) => resolve(paths.env, file));
  const missingFiles = files.filter((file) => !existsSync(file));
  const byName = new Map<string, Requirement[]>();
  for (const file of files.filter((candidate) => existsSync(candidate))) {
    for (const requirement of parseRequirements(file)) {
      byName.set(requirement.name, [...(byName.get(requirement.name) ?? []), requirement]);
    }
  }
  const conflicts = [...byName.entries()]
    .filter(([, specs]) => new Set(specs.map((entry) => entry.spec)).size > 1)
    .map(([conflictName, specs]) => ({ name: conflictName, specs }));
  const venv = join(paths.venvs, name);
  const stamp = join(venv, STAMP);
  const state = !existsSync(venvPython(venv, platform))
    ? "missing"
    : missingFiles.length === 0 &&
        existsSync(stamp) &&
        readFileSync(stamp, "utf8").trim() === requirementsHash(files)
      ? "ready"
      : "stale";
  return {
    name,
    python: spec.python ?? "3.12",
    venv,
    files,
    missingFiles,
    conflicts,
    state,
  };
}

export function envCommands(plan: EnvPlan, platform = process.platform): string[][] {
  if (plan.state === "ready") return [];
  const commands: string[][] = [];
  if (plan.state === "missing") commands.push(["uv", "venv", "--python", plan.python, plan.venv]);
  if (plan.files.length > 0) {
    commands.push([
      "uv",
      "pip",
      "install",
      "--python",
      venvPython(plan.venv, platform),
      ...plan.files.flatMap((file) => ["-r", file]),
    ]);
  }
  return commands;
}

/** Creates or refreshes the venv. Refuses while requirement files are missing or conflict. */
export function ensureEnv(plan: EnvPlan): void {
  if (plan.missingFiles.length > 0) {
    throw new Error(`requirements が見つかりません: ${plan.missingFiles.join(", ")}`);
  }
  if (plan.conflicts.length > 0) {
    throw new Error(
      `同じ環境の中でバージョン指定が衝突しています: ${plan.conflicts.map((c) => c.name).join(", ")}。環境を分けるか、どちらかに揃えてください。`,
    );
  }
  for (const [command, ...args] of envCommands(plan)) {
    const result = spawnSync(command!, args, { stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} が失敗しました。`);
  }
  if (plan.state !== "ready") {
    writeFileSync(join(plan.venv, STAMP), `${requirementsHash(plan.files)}\n`);
  }
}

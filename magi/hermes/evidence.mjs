import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";


export function readThreadEvidence(stateDir, threadId) {
  const serverBin = [
    process.env.MAGI_SERVER_BIN,
    fileURLToPath(new URL("../../apps/server/dist/bin.mjs", import.meta.url)),
    fileURLToPath(new URL("../../server/dist/bin.mjs", import.meta.url)),
  ].find(path => path && existsSync(path));
  if (!serverBin) throw new Error("MAGI server binary not found. Set MAGI_SERVER_BIN.");
  const output = execFileSync(process.execPath, [
    serverBin, "thread", "show", threadId, "--base-dir", stateDir, "--messages", "30", "--json",
  ], {
    env: { ...process.env, T3CODE_PORT: process.env.MAGI_HERMES_PORT ?? "3774" },
    encoding: "utf8",
    timeout: 25_000,
    windowsHide: true,
  });
  return JSON.parse(output);
}

function git(cwd, args) {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
  });
}

export function verifyEvidence({ project, worktree, artifact, marker, baseCommit }) {
  const root = realpathSync(worktree);
  const projectRoot = realpathSync(project);
  const checkouts = git(projectRoot, ["worktree", "list", "--porcelain", "-z"])
    .split("\0")
    .filter((field) => field.startsWith("worktree "))
    .map((field) => field.slice(9));
  if (root === projectRoot || !checkouts.some((path) => {
    try {
      return realpathSync(path) === root;
    } catch (error) {
      if (error.code === "ENOENT") return false;
      throw error;
    }
  })) {
    throw new Error("Evidence must come from an isolated worktree of this project.");
  }
  const path = realpathSync(resolve(root, artifact));
  const inside = relative(root, path);
  if (!inside || isAbsolute(inside) || inside === ".." || inside.startsWith(`..${sep}`)) {
    throw new Error("Artifact is outside its worktree.");
  }
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > 200_000) throw new Error("Invalid artifact type or size.");
  const bytes = readFileSync(path);
  if (!bytes.toString("utf8").includes(marker)) {
    throw new Error("Artifact does not contain this run's marker.");
  }
  if (!/^[a-f0-9]{40,64}$/.test(baseCommit)) throw new Error("Invalid base commit.");
  const hash = (data) => createHash("sha256").update(data).digest("hex");
  const diff = git(root, ["diff", "--binary", "--no-ext-diff", "--no-textconv", baseCommit, "--"]);
  const status = git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  // Keep the approved scope reproducible. Unknown untracked files have no content in git diff.
  if (status.split("\0").some((entry) => entry.startsWith("?? "))) {
    throw new Error("Include new files in the worktree index before handing off evidence.");
  }
  return { worktree: root, artifact: inside, artifactHash: hash(bytes), diffHash: hash(diff), diff };
}

export function resolveCommit(project, baseRef) {
  return git(project, ["rev-parse", "--verify", "--end-of-options", `${baseRef}^{commit}`]).trim();
}

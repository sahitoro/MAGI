import { readFileSync } from "node:fs";
import { isAbsolute, join, win32 } from "node:path";

const subscriptionDrivers = new Set(["codex", "claudeAgent", "antigravity"]);
const snapshotMaxAgeMs = 10 * 60_000;
const authenticationMaxAgeMs = 24 * 60 * 60_000;

function recent(timestamp, now, maxAge = snapshotMaxAgeMs) {
  const age = now - Date.parse(timestamp);
  return age >= 0 && age <= maxAge;
}

function quotaFromSnapshot(limits, model, now) {
  if (!limits || limits.needsUsageAccess || limits.unavailable || !recent(limits.checkedAt, now)) {
    return "unknown";
  }
  if (limits.zeroSpendCap) return "exhausted";
  const windows = (limits.windows ?? []).filter((window) =>
    !window.providerIds?.length &&
    (!window.modelIds?.length || window.modelIds.includes(model)) &&
    typeof window.usedPercent === "number" &&
    (!window.resetsAt || Date.parse(window.resetsAt) > now));
  if (windows.some((window) => window.usedPercent >= 100)) return "exhausted";
  return windows.length ? "available" : "unknown";
}

export function observedWorkers(candidates, stateDir, now = Date.now()) {
  if (!stateDir) throw new Error("Start MAGI with start-hermes-local.cmd.");
  return candidates.map((candidate) => {
    if (!/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(candidate.instanceId)) {
      throw new Error("Invalid CLI provider instance ID.");
    }
    let snapshot;
    try {
      snapshot = JSON.parse(readFileSync(join(stateDir, "caches", `${candidate.instanceId}.json`), "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
    }
    const authenticated = Boolean(snapshot?.instanceId === candidate.instanceId &&
      subscriptionDrivers.has(snapshot.driver) && snapshot.enabled && snapshot.installed &&
      snapshot.status === "ready" && snapshot.auth?.status === "authenticated" &&
      recent(snapshot.checkedAt, now, authenticationMaxAgeMs));
    const observedQuota = authenticated ? quotaFromSnapshot(snapshot.usageLimits, candidate.model, now) : "unknown";
    const quota = candidate.quota === "exhausted" ? "exhausted" : observedQuota;
    return {
      ...candidate,
      authenticated: candidate.authenticated && authenticated,
      quota,
    };
  });
}

export function validatePlan(plan, projectId, allowedWorkers) {
  if (plan.schemaVersion !== 1 || plan.projectId !== projectId || plan.tasks.length !== 3) {
    throw new Error("Expected plan version 1 with two independent tasks and a synthesis task.");
  }
  const byId = new Map();
  for (const task of plan.tasks) {
    if (!/^[a-z][a-z0-9-]{0,39}$/.test(task.taskId) || byId.has(task.taskId) ||
        task.maxAttempts !== 1 || !task.acceptance.trim() || !task.brief.trim() ||
        !["implementation", "review", "synthesis"].includes(task.kind) ||
        (task.kind === "synthesis" ? task.executorPolicy.length > 0 :
          !task.executorPolicy.length || task.executorPolicy.some((id) => !allowedWorkers.has(id)))) {
      throw new Error(`Invalid task: ${task.taskId}`);
    }
    byId.set(task.taskId, task);
  }
  const implementation = plan.tasks.find((task) => task.kind === "implementation");
  const review = plan.tasks.find((task) => task.kind === "review");
  const synthesis = plan.tasks.find((task) => task.kind === "synthesis");
  if (!implementation || !review || !synthesis || implementation.dependsOn.length ||
      review.dependsOn.length || synthesis.dependsOn.length !== 2 ||
      ![implementation, review].every((task) => synthesis.dependsOn.includes(task.taskId))) {
    throw new Error("Dependencies must connect both independent tasks to the synthesis.");
  }
  return { implementation, review, synthesis };
}

export function eligibleWorkers(candidates, plannerId) {
  const workers = new Map();
  const seen = new Set([plannerId]);
  for (const candidate of candidates) {
    if (seen.has(candidate.instanceId)) {
      throw new Error("Worker identities must be unique and cannot be the Hermes planner.");
    }
    seen.add(candidate.instanceId);
    if (candidate.authenticated && candidate.dataAllowed && candidate.toolsAvailable &&
        candidate.hostOs === process.platform && candidate.contract === "cli-subscription" &&
        (candidate.quota === "available" || candidate.quota === "unknown")) {
      workers.set(candidate.instanceId, candidate);
    }
  }
  return workers;
}

export function recommend(task, workers, preferredIds = []) {
  const available = task.executorPolicy.map((id) => workers.get(id)).filter(Boolean);
  const preference = (id) => {
    const index = preferredIds.indexOf(id);
    return index === -1 ? preferredIds.length : index;
  };
  available.sort((a, b) => Number(b.quota === "available") - Number(a.quota === "available") ||
    preference(a.instanceId) - preference(b.instanceId));
  const [worker] = available;
  if (!worker) throw new Error(`No eligible worker for ${task.taskId}.`);
  return worker;
}

export function checkProject(path) {
  if (!isAbsolute(path) && !win32.isAbsolute(path)) throw new Error("Use an absolute project folder.");
}

const VALID_DAG_KINDS = new Set([
  "implementation",
  "review",
  "verification",
  "external_wait",
  "synthesis",
]);

/**
 * Validate an arbitrary multi-phase DAG plan (schemaVersion 2) for long-running projects.
 * Detects duplicate IDs, missing dependencies, cycles, and invalid retry limits before launching any agent.
 */
export function validateDagPlan(plan, projectId, allowedWorkers) {
  if (!plan || plan.schemaVersion !== 2 || plan.projectId !== projectId || !Array.isArray(plan.tasks) || plan.tasks.length < 1) {
    throw new Error("Expected DAG plan schemaVersion 2 with at least one task.");
  }
  const byId = new Map();
  for (const task of plan.tasks) {
    const maxAttempts = task?.maxAttempts ?? 1;
    if (
      typeof task?.taskId !== "string" ||
      !/^[a-z][a-z0-9-]{0,49}$/.test(task.taskId) ||
      byId.has(task.taskId) ||
      !VALID_DAG_KINDS.has(task.kind) ||
      typeof task.brief !== "string" || !task.brief.trim() ||
      typeof task.acceptance !== "string" || !task.acceptance.trim() ||
      !Array.isArray(task.dependsOn) ||
      !Array.isArray(task.executorPolicy) ||
      !Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 5
    ) {
      throw new Error(`Invalid DAG task: ${String(task?.taskId)}`);
    }
    const needsWorker = task.kind !== "synthesis" && task.kind !== "external_wait";
    if (needsWorker) {
      if (!task.executorPolicy.length || task.executorPolicy.some((id) => !allowedWorkers.has(id))) {
        throw new Error(`Invalid executorPolicy for task: ${task.taskId}`);
      }
    }
    byId.set(task.taskId, { ...task, maxAttempts });
  }

  for (const task of byId.values()) {
    for (const dep of task.dependsOn) {
      if (!byId.has(dep)) {
        throw new Error(`Task ${task.taskId} depends on unknown task ${dep}.`);
      }
      if (dep === task.taskId) {
        throw new Error(`Task ${task.taskId} cannot depend on itself.`);
      }
    }
  }

  const waves = planExecutionWaves([...byId.values()]);
  return { tasks: [...byId.values()], byId, waves };
}

/**
 * Partition validated DAG tasks into topologically ordered execution waves.
 * Throws if any cycle exists.
 */
export function planExecutionWaves(tasks) {
  const remaining = new Map(tasks.map((t) => [t.taskId, t]));
  const completed = new Set();
  const waves = [];

  while (remaining.size > 0) {
    const ready = [];
    for (const task of remaining.values()) {
      if (task.dependsOn.every((dep) => completed.has(dep))) {
        ready.push(task);
      }
    }
    if (ready.length === 0) {
      const cycleIds = [...remaining.keys()].join(", ");
      throw new Error(`Circular dependency detected among tasks: ${cycleIds}`);
    }
    waves.push(ready);
    for (const task of ready) {
      completed.add(task.taskId);
      remaining.delete(task.taskId);
    }
  }
  return waves;
}

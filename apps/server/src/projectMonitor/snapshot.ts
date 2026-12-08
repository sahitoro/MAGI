import type { ProjectMonitorSnapshot } from "@t3tools/contracts";

export type PmFailureKind = "cli_missing" | "not_registered" | "unavailable";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const finiteNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

const stringOrNull = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

/**
 * Reduces `pm status --json` to the fields MAGI shows. Request bodies, task names and evidence
 * are dropped on purpose. A task without a numeric estimate is counted as unestimated and is
 * never folded into the totals as 0, so "unknown" stays distinct from "nothing remaining".
 */
export function normalizeSnapshot(raw: unknown, pmProjectId: string): ProjectMonitorSnapshot | null {
  if (!isRecord(raw)) return null;
  const tasks = Array.isArray(raw.tasks) ? raw.tasks : [];
  let completedEffort = 0;
  let remainingEffort = 0;
  let unestimatedTasks = 0;
  for (const task of tasks) {
    if (!isRecord(task) || task.status === "cancelled") continue;
    const completed = finiteNumber(task.completed_effort);
    const remaining = finiteNumber(task.remaining_effort);
    if (completed === null || remaining === null) {
      unestimatedTasks += 1;
      continue;
    }
    completedEffort += completed;
    remainingEffort += remaining;
  }
  const requests = Array.isArray(raw.requests) ? raw.requests : [];
  const pendingRequests = requests.filter(
    (request) => isRecord(request) && request.status === "pending",
  ).length;
  const revision = finiteNumber(raw.revision);
  if (revision === null || !Number.isInteger(revision)) return null;
  return {
    pmProjectId,
    name: typeof raw.name === "string" ? raw.name : pmProjectId,
    status: typeof raw.status === "string" ? raw.status : "unknown",
    revision,
    completedEffort,
    remainingEffort,
    totalEffort: completedEffort + remainingEffort,
    unestimatedTasks,
    pendingRequests,
    updatedAt: stringOrNull(raw.updated_at),
    appliedAt: stringOrNull(raw.applied_at),
  } as ProjectMonitorSnapshot;
}

export function classifyFailure(input: {
  readonly spawnFailed: boolean;
  readonly stdout: string;
  readonly stderr: string;
}): PmFailureKind {
  if (input.spawnFailed) return "cli_missing";
  const text = `${input.stderr}\n${input.stdout}`;
  if (/snapshot not found for project/i.test(text)) return "not_registered";
  return "unavailable";
}

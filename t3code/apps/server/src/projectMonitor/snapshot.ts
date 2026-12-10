import type {
  ProjectMonitorOutboxEntry,
  ProjectMonitorReadState,
  ProjectMonitorSnapshot,
  ProjectMonitorSync,
} from "@t3tools/contracts";

export type PmFailureKind = Exclude<ProjectMonitorReadState, "ok">;

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const records = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isRecord) : []);

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

const text = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;

const optionalText = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

const effort = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

const count = (value: unknown): number => {
  const number = effort(value);
  return number === null ? 0 : Math.trunc(number);
};

const isoOrNull = (value: unknown): string | null =>
  typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : null;

/**
 * Converts `pm status --json` into the view MAGI shows. A task without a numeric estimate is
 * counted as unestimated and never folded into the totals as 0.
 */
export function normalizeSnapshot(
  raw: unknown,
  pmProjectId: string,
): ProjectMonitorSnapshot | null {
  if (!isRecord(raw)) return null;
  const revision = effort(raw.revision);
  if (revision === null || !Number.isInteger(revision)) return null;

  const rawTasks = records(raw.tasks);
  const rawRequests = records(raw.requests);
  const completedIds = new Set(
    rawTasks.filter((task) => task.status === "completed").map((task) => task.id),
  );

  let completedEffort = 0;
  let remainingEffort = 0;
  let unestimatedTasks = 0;
  const tasks = rawTasks.map((task) => {
    const id = text(task.id);
    const completed = effort(task.completed_effort) ?? 0;
    const remaining = effort(task.remaining_effort);
    if (task.status !== "cancelled") {
      completedEffort += completed;
      if (remaining === null) unestimatedTasks += 1;
      else remainingEffort += remaining;
    }
    const dependsOn = strings(task.depends_on);
    const job = isRecord(task.external_job) ? task.external_job : null;
    return {
      id,
      name: text(task.name, id),
      status: text(task.status, "unknown"),
      baselineEffort: effort(task.baseline_effort),
      completedEffort: completed,
      remainingEffort: remaining,
      dependsOn,
      acceptance: text(task.acceptance),
      evidence: strings(task.evidence),
      blockedBy: [
        ...dependsOn.filter((dependency) => !completedIds.has(dependency)),
        ...rawRequests
          .filter((request) => request.status === "pending")
          .filter((request) => strings(request.blocking_tasks).includes(id))
          .map((request) => text(request.id)),
      ],
      externalJob: job
        ? [job.system, job.job_id, job.exit_status ?? "実行中"].map(String).join(" / ")
        : null,
    };
  });

  const requests = rawRequests.map((request) => {
    const response = isRecord(request.response) ? request.response : null;
    return {
      id: text(request.id),
      type: text(request.type),
      status: text(request.status),
      priority: text(request.priority),
      title: text(request.title),
      question: text(request.question),
      reason: text(request.reason),
      options: records(request.options).map((option) => ({
        id: text(option.id),
        label: text(option.label, text(option.id)),
      })),
      recommended: optionalText(request.recommended),
      blockingTasks: strings(request.blocking_tasks),
      requestRevision: count(request.request_revision),
      response: response
        ? {
            eventId: text(response.event_id),
            requestRevision: count(response.request_revision),
            decision: text(response.decision),
            optionId: optionalText(response.option_id),
            comment: text(response.comment),
            answeredAt: optionalText(response.answered_at),
          }
        : null,
      resumed: false,
    };
  });

  const activity = isRecord(raw.last_activity) ? raw.last_activity : null;
  return {
    pmProjectId,
    name: text(raw.name, pmProjectId),
    goal: text(raw.goal),
    goalStatus: optionalText(raw.goal_status),
    status: text(raw.status, "unknown"),
    revision,
    baselineEffort: effort(raw.baseline_effort) ?? 0,
    completedEffort,
    remainingEffort,
    totalEffort: completedEffort + remainingEffort,
    unestimatedTasks,
    pendingRequests: requests.filter((request) => request.status === "pending").length,
    updatedAt: isoOrNull(raw.updated_at),
    appliedAt: isoOrNull(raw.applied_at),
    lastActivity: activity
      ? {
          agent: text(activity.agent),
          sessionId: optionalText(activity.session_id),
          taskId: optionalText(activity.task_id),
          state: text(activity.state),
          summary: text(activity.summary),
          reportedAt: text(activity.reported_at),
        }
      : null,
    tasks,
    requests,
    history: records(raw.effort_history).map((entry) => ({
      revision: count(entry.revision),
      at: text(entry.at),
      type: text(entry.type),
      taskId: optionalText(entry.task_id),
      done: effort(entry.after_done) ?? 0,
      total: effort(entry.after_total) ?? 0,
      reason: text(entry.reason),
    })),
  } as ProjectMonitorSnapshot;
}

const outboxEntry = (entry: Json): ProjectMonitorOutboxEntry => {
  const receipt = isRecord(entry.receipt) ? entry.receipt : null;
  const detail = [
    optionalText(receipt?.code),
    optionalText(receipt?.message),
    isRecord(entry.payload) ? JSON.stringify(entry.payload) : null,
  ].filter((part) => part !== null);
  const revision = effort(receipt?.revision);
  return {
    eventId: text(entry.event_id),
    type: text(entry.type),
    state: text(entry.state),
    createdAt: optionalText(entry.created_at),
    revision: revision === null ? null : Math.trunc(revision),
    detail: detail.length > 0 ? detail.join(" / ") : null,
  } as ProjectMonitorOutboxEntry;
};

/** Reads `pm sync-status` output, which exits non-zero while anything is unconfirmed. */
export function normalizeSync(raw: unknown): ProjectMonitorSync | null {
  if (!isRecord(raw) || !Array.isArray(raw.unconfirmed)) return null;
  return {
    unconfirmed: records(raw.unconfirmed).map(outboxEntry),
    conflicts: records(raw.conflicts).map(outboxEntry),
    applied: records(raw.recent_applied).map(outboxEntry).reverse(),
  };
}

export function classifyFailure(input: {
  readonly spawnFailed: boolean;
  readonly stdout: string;
  readonly stderr: string;
}): PmFailureKind {
  if (input.spawnFailed) return "cli_missing";
  const output = `${input.stderr}\n${input.stdout}`;
  if (/snapshot not found for project/i.test(output)) return "not_registered";
  return "unavailable";
}

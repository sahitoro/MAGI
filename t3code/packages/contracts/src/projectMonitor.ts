import { ModelSelection } from "./modelSelection.ts";
import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** Id of a project in Project Monitor (`pm`), not a MAGI project id. */
export const ProjectMonitorProjectId = TrimmedNonEmptyString.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/),
);
export type ProjectMonitorProjectId = typeof ProjectMonitorProjectId.Type;

const TaskId = TrimmedNonEmptyString.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/));
const Text = TrimmedNonEmptyString.check(Schema.isMaxLength(2000));
const ShortText = TrimmedNonEmptyString.check(Schema.isMaxLength(200));
/** Passed to `pm` as one argument value; a leading dash would be read as an option. */
const ArgText = Text.check(Schema.isPattern(/^[^-]/));
const Effort = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0));
const Priority = Schema.Literals(["low", "medium", "high", "critical"]);
const Confidence = Schema.Literals(["low", "medium", "high"]);
const RequestType = Schema.Literals(["approval", "decision", "review", "input"]);

export const ProjectMonitorTask = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  status: Schema.String,
  /** null means not estimated yet, which is different from 0. */
  baselineEffort: Schema.NullOr(Schema.Number),
  completedEffort: Schema.Number,
  remainingEffort: Schema.NullOr(Schema.Number),
  dependsOn: Schema.Array(Schema.String),
  acceptance: Schema.String,
  evidence: Schema.Array(Schema.String),
  /** Unfinished dependencies and pending requests that keep this task from starting. */
  blockedBy: Schema.Array(Schema.String),
  externalJob: Schema.NullOr(Schema.String),
});
export type ProjectMonitorTask = typeof ProjectMonitorTask.Type;

export const ProjectMonitorResponse = Schema.Struct({
  eventId: Schema.String,
  requestRevision: NonNegativeInt,
  decision: Schema.String,
  optionId: Schema.NullOr(Schema.String),
  comment: Schema.String,
  answeredAt: Schema.NullOr(Schema.String),
});
export type ProjectMonitorResponse = typeof ProjectMonitorResponse.Type;

export const ProjectMonitorRequest = Schema.Struct({
  id: Schema.String,
  type: Schema.String,
  status: Schema.String,
  priority: Schema.String,
  title: Schema.String,
  question: Schema.String,
  reason: Schema.String,
  options: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
  recommended: Schema.NullOr(Schema.String),
  blockingTasks: Schema.Array(Schema.String),
  requestRevision: NonNegativeInt,
  response: Schema.NullOr(ProjectMonitorResponse),
  /** The user already restarted work from this response. */
  resumed: Schema.Boolean,
});
export type ProjectMonitorRequest = typeof ProjectMonitorRequest.Type;

export const ProjectMonitorHistoryEntry = Schema.Struct({
  revision: NonNegativeInt,
  at: Schema.String,
  type: Schema.String,
  taskId: Schema.NullOr(Schema.String),
  done: Schema.Number,
  total: Schema.Number,
  reason: Schema.String,
});
export type ProjectMonitorHistoryEntry = typeof ProjectMonitorHistoryEntry.Type;

export const ProjectMonitorSnapshot = Schema.Struct({
  pmProjectId: ProjectMonitorProjectId,
  name: Schema.String,
  goal: Schema.String,
  goalStatus: Schema.NullOr(Schema.String),
  status: Schema.String,
  revision: NonNegativeInt,
  baselineEffort: Schema.Number,
  completedEffort: Schema.Number,
  remainingEffort: Schema.Number,
  totalEffort: Schema.Number,
  /** Tasks without a numeric estimate. Progress is provisional while this is not 0. */
  unestimatedTasks: NonNegativeInt,
  pendingRequests: NonNegativeInt,
  updatedAt: Schema.NullOr(IsoDateTime),
  appliedAt: Schema.NullOr(IsoDateTime),
  lastActivity: Schema.NullOr(
    Schema.Struct({
      agent: Schema.String,
      sessionId: Schema.NullOr(Schema.String),
      taskId: Schema.NullOr(Schema.String),
      state: Schema.String,
      summary: Schema.String,
      reportedAt: Schema.String,
    }),
  ),
  tasks: Schema.Array(ProjectMonitorTask),
  requests: Schema.Array(ProjectMonitorRequest),
  history: Schema.Array(ProjectMonitorHistoryEntry),
});
export type ProjectMonitorSnapshot = typeof ProjectMonitorSnapshot.Type;

export const ProjectMonitorOutboxEntry = Schema.Struct({
  eventId: Schema.String,
  type: Schema.String,
  state: Schema.String,
  createdAt: Schema.NullOr(Schema.String),
  /** Revision the cloud applied it at. */
  revision: Schema.NullOr(NonNegativeInt),
  /** Why the cloud refused it, and what it tried to write. */
  detail: Schema.NullOr(Schema.String),
});
export type ProjectMonitorOutboxEntry = typeof ProjectMonitorOutboxEntry.Type;

export const ProjectMonitorSync = Schema.Struct({
  unconfirmed: Schema.Array(ProjectMonitorOutboxEntry),
  conflicts: Schema.Array(ProjectMonitorOutboxEntry),
  applied: Schema.Array(ProjectMonitorOutboxEntry),
});
export type ProjectMonitorSync = typeof ProjectMonitorSync.Type;

export const ProjectMonitorReadState = Schema.Literals([
  "ok",
  "cli_missing",
  "not_registered",
  "unavailable",
]);
export type ProjectMonitorReadState = typeof ProjectMonitorReadState.Type;

export const ProjectMonitorCase = Schema.Struct({
  pmProjectId: ProjectMonitorProjectId,
  magiProjectId: Schema.NullOr(Schema.String),
  autoRecord: Schema.Boolean,
  state: ProjectMonitorReadState,
  message: Schema.NullOr(Schema.String),
  /** Last successful snapshot. Kept after a failed read. */
  snapshot: Schema.NullOr(ProjectMonitorSnapshot),
  fetchedAt: Schema.NullOr(IsoDateTime),
  sync: Schema.NullOr(ProjectMonitorSync),
  threads: Schema.Array(Schema.Struct({ threadId: Schema.String, taskId: Schema.String })),
});
export type ProjectMonitorCase = typeof ProjectMonitorCase.Type;

export const ProjectMonitorRadar = Schema.Struct({
  /** The `pm` executable in use; null means the default `pm` on PATH. */
  executable: Schema.NullOr(Schema.String),
  cases: Schema.Array(ProjectMonitorCase),
  /** Registered projects that can still be linked. */
  available: Schema.Array(Schema.Struct({ pmProjectId: Schema.String, name: Schema.String })),
});
export type ProjectMonitorRadar = typeof ProjectMonitorRadar.Type;

export const ProjectMonitorRadarInput = Schema.Struct({
  refresh: Schema.optional(Schema.Boolean),
});
export type ProjectMonitorRadarInput = typeof ProjectMonitorRadarInput.Type;

/** Changes MAGI's own settings only; Project Monitor data is not written. */
export const ProjectMonitorConfigInput = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("link"),
    pmProjectId: ProjectMonitorProjectId,
    magiProjectId: Schema.NullOr(TrimmedNonEmptyString),
    autoRecord: Schema.Boolean,
  }),
  Schema.Struct({ op: Schema.Literal("unlink"), pmProjectId: ProjectMonitorProjectId }),
  Schema.Struct({
    op: Schema.Literal("executable"),
    /** null uses `pm` on PATH. */
    executable: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(1024))),
  }),
  Schema.Struct({
    op: Schema.Literal("thread"),
    pmProjectId: ProjectMonitorProjectId,
    threadId: TrimmedNonEmptyString,
    /** null removes the association. */
    taskId: Schema.NullOr(TaskId),
  }),
]);
export type ProjectMonitorConfigInput = typeof ProjectMonitorConfigInput.Type;

const NewTask = Schema.Struct({
  id: TaskId,
  name: ShortText,
  effort: Schema.NullOr(Effort),
  acceptance: Text,
  dependsOn: Schema.Array(TaskId),
});

export const ProjectMonitorCommand = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("register"),
    name: ShortText,
    goal: Text,
    priority: Priority,
    tasks: Schema.Array(NewTask),
  }),
  Schema.Struct({ type: Schema.Literal("start"), taskId: TaskId, summary: ArgText }),
  Schema.Struct({
    type: Schema.Literal("progress"),
    taskId: TaskId,
    earned: Effort,
    remaining: Schema.NullOr(Effort),
    evidence: Schema.Array(ArgText),
    summary: ArgText,
  }),
  Schema.Struct({
    type: Schema.Literal("reestimate"),
    taskId: TaskId,
    remaining: Schema.NullOr(Effort),
    reason: ArgText,
    confidence: Confidence,
  }),
  Schema.Struct({
    type: Schema.Literal("complete"),
    taskId: TaskId,
    earned: Effort,
    /** Completion always names what proves the acceptance condition. */
    evidence: Schema.NonEmptyArray(ArgText),
  }),
  Schema.Struct({ type: Schema.Literal("addTask"), task: NewTask, reason: ArgText }),
  Schema.Struct({ type: Schema.Literal("cancelTask"), taskId: TaskId, reason: ArgText }),
  Schema.Struct({
    type: Schema.Literal("externalWait"),
    taskId: TaskId,
    jobId: ArgText,
    system: ArgText,
    summary: ArgText,
  }),
  Schema.Struct({
    type: Schema.Literal("externalResult"),
    taskId: TaskId,
    jobId: ArgText,
    exitStatus: ArgText,
    evidence: Schema.Array(ArgText),
    summary: ArgText,
  }),
  Schema.Struct({
    type: Schema.Literal("request"),
    requestId: TaskId,
    requestType: RequestType,
    priority: Priority,
    title: ShortText,
    question: Text,
    reason: Text,
    options: Schema.Array(Schema.Struct({ id: TaskId, label: ShortText })),
    recommended: Schema.NullOr(TaskId),
    blockingTasks: Schema.Array(TaskId),
  }),
  Schema.Struct({
    type: Schema.Literal("ack"),
    requestId: ArgText,
    requestRevision: NonNegativeInt,
    responseEventId: ArgText,
  }),
  Schema.Struct({ type: Schema.Literal("flush") }),
  Schema.Struct({
    type: Schema.Literal("resolve"),
    eventId: ArgText,
    resolution: Schema.Literals(["retry", "discard"]),
  }),
]);
export type ProjectMonitorCommand = typeof ProjectMonitorCommand.Type;

export const ProjectMonitorCommandInput = Schema.Struct({
  pmProjectId: ProjectMonitorProjectId,
  /** Chosen by the client once per submission, so a resend is never counted twice. */
  eventId: Schema.String.check(Schema.isUUID()),
  command: ProjectMonitorCommand,
});
export type ProjectMonitorCommandInput = typeof ProjectMonitorCommandInput.Type;

export const ProjectMonitorCommandResult = Schema.Struct({
  ok: Schema.Boolean,
  eventId: Schema.NullOr(Schema.String),
  message: Schema.String,
  radar: ProjectMonitorRadar,
});
export type ProjectMonitorCommandResult = typeof ProjectMonitorCommandResult.Type;

export const ProjectMonitorResumeInput = Schema.Struct({
  pmProjectId: ProjectMonitorProjectId,
  requestId: TrimmedNonEmptyString,
  requestRevision: NonNegativeInt,
});
export type ProjectMonitorResumeInput = typeof ProjectMonitorResumeInput.Type;

export const ProjectMonitorResumeResult = Schema.Struct({
  ok: Schema.Boolean,
  message: Schema.String,
  /** Text to put in the composer. The user sends it. */
  prompt: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(Schema.String),
});
export type ProjectMonitorResumeResult = typeof ProjectMonitorResumeResult.Type;

const PlanLimit = NonNegativeInt.check(Schema.isBetween({ minimum: 1, maximum: 100 }));
const PlanTodos = Schema.Array(Schema.Struct({ text: Text, done: Schema.Boolean })).check(
  Schema.isMaxLength(40),
);
const Strategy = {
  concept: Schema.optional(Schema.String.check(Schema.isMaxLength(4000))),
  fresh: Schema.optional(Schema.Boolean),
  delegate: Schema.optional(Schema.Boolean),
};
export const LongPlanInput = Schema.Union([
  Schema.Struct({ action: Schema.Literal("list") }),
  Schema.Struct({
    action: Schema.Literal("create"),
    ...Strategy,
    title: ShortText,
    threadId: Schema.optional(ShortText),
    projectId: Schema.optional(ShortText),
    modelSelection: Schema.optional(ModelSelection),
    todos: Schema.optional(PlanTodos),
    goal: TrimmedNonEmptyString.check(Schema.isMaxLength(12000)),
    limit: PlanLimit,
  }),
  Schema.Struct({
    action: Schema.Literal("edit"),
    ...Strategy,
    id: ShortText,
    revision: NonNegativeInt,
    title: ShortText,
    goal: TrimmedNonEmptyString.check(Schema.isMaxLength(12000)),
    todos: PlanTodos,
  }),
  Schema.Struct({ action: Schema.Literals(["pause", "resume", "remove"]), id: ShortText }),
]);
export type LongPlanInput = typeof LongPlanInput.Type;
export const LongPlanReport = Schema.Struct({
  summary: Text,
  todos: PlanTodos,
  decision: Schema.Literals(["continue", "done", "blocked"]),
});
export type LongPlanReport = typeof LongPlanReport.Type;
export const LongPlan = Schema.Struct({
  ...Strategy,
  modelSelection: Schema.optional(ModelSelection),
  history: Schema.optional(Schema.Array(ShortText)),
  id: ShortText,
  threadId: ShortText,
  projectId: ShortText,
  title: ShortText,
  goal: Schema.String,
  revision: NonNegativeInt,
  editedDuringRun: Schema.Boolean,
  limit: PlanLimit,
  rounds: NonNegativeInt,
  remaining: NonNegativeInt,
  status: Schema.Literals(["active", "paused", "blocked", "done"]),
  runId: Schema.NullOr(Schema.String),
  report: Schema.NullOr(LongPlanReport),
  notice: Schema.String,
  updated: Schema.String,
});
export type LongPlan = typeof LongPlan.Type;
export const LongPlanResult = Schema.Struct({
  plans: Schema.Array(LongPlan),
  error: Schema.NullOr(Schema.String),
});

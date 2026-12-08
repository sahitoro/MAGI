import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** Id of a project in Project Monitor (`pm`), not a MAGI project id. */
export const ProjectMonitorProjectId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(128),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]*$/),
);
export type ProjectMonitorProjectId = typeof ProjectMonitorProjectId.Type;

/**
 * Narrow progress view of one Project Monitor project. Request bodies and task details are not
 * carried: MAGI shows only totals and counts.
 */
export const ProjectMonitorSnapshot = Schema.Struct({
  pmProjectId: ProjectMonitorProjectId,
  name: Schema.String,
  status: Schema.String,
  revision: NonNegativeInt,
  completedEffort: Schema.Number,
  remainingEffort: Schema.Number,
  totalEffort: Schema.Number,
  /** Tasks without a numeric estimate. Distinct from a task with 0 remaining EP. */
  unestimatedTasks: NonNegativeInt,
  pendingRequests: NonNegativeInt,
  updatedAt: Schema.NullOr(IsoDateTime),
  appliedAt: Schema.NullOr(IsoDateTime),
});
export type ProjectMonitorSnapshot = typeof ProjectMonitorSnapshot.Type;

export const ProjectMonitorRadarState = Schema.Literals([
  "unmapped",
  "ok",
  "cli_missing",
  "not_registered",
  "unavailable",
]);
export type ProjectMonitorRadarState = typeof ProjectMonitorRadarState.Type;

export const ProjectMonitorRadar = Schema.Struct({
  state: ProjectMonitorRadarState,
  /** The `pm` executable in use; null means the default `pm` on PATH. */
  executable: Schema.NullOr(Schema.String),
  pmProjectId: Schema.NullOr(ProjectMonitorProjectId),
  /** Last successful snapshot. Kept after a failed refresh. */
  snapshot: Schema.NullOr(ProjectMonitorSnapshot),
  /** When `snapshot` was fetched. */
  fetchedAt: Schema.NullOr(IsoDateTime),
  message: Schema.NullOr(Schema.String),
});
export type ProjectMonitorRadar = typeof ProjectMonitorRadar.Type;

export const ProjectMonitorRadarInput = Schema.Struct({
  /** MAGI project id the mapping belongs to. */
  projectId: TrimmedNonEmptyString,
  refresh: Schema.optional(Schema.Boolean),
});
export type ProjectMonitorRadarInput = typeof ProjectMonitorRadarInput.Type;

export const ProjectMonitorConfigInput = Schema.Struct({
  projectId: TrimmedNonEmptyString,
  /** null clears the mapping. */
  pmProjectId: Schema.NullOr(ProjectMonitorProjectId),
  /** null keeps the default `pm` on PATH. */
  executable: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(1024))),
});
export type ProjectMonitorConfigInput = typeof ProjectMonitorConfigInput.Type;

import { ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";

export interface ProjectMonitorThread {
  readonly runId: string | null;
  readonly active: boolean;
  readonly status: string;
  /** Provider instance that runs the thread, e.g. `claudeAgent` or `hermes`. */
  readonly agent: string;
  readonly title: string;
}

/** The little Project Monitor needs to know about a thread. */
export class ProjectMonitorThreads extends Context.Service<
  ProjectMonitorThreads,
  { readonly get: (threadId: string) => Effect.Effect<ProjectMonitorThread | null> }
>()("t3/projectMonitor/ProjectMonitorThreads") {}

const ACTIVE = new Set(["preparing", "queued", "starting", "running", "waiting"]);

export const layer = Layer.effect(
  ProjectMonitorThreads,
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const get = Effect.fn("ProjectMonitorThreads.get")(function* (threadId: string) {
      // A read failure is not a finished run; try again on the next pass.
      const shell = yield* projections
        .getThreadShell(ThreadId.make(threadId))
        .pipe(Effect.orElseSucceed(() => null));
      if (shell === null) return null;
      return {
        runId: shell.latestRunId,
        active: shell.activityRunStatus != null || ACTIVE.has(shell.status),
        status: shell.status,
        agent: shell.providerInstanceId,
        title: shell.title,
      } satisfies ProjectMonitorThread;
    });
    return ProjectMonitorThreads.of({ get });
  }),
);

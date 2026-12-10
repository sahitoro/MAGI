import { describe, expect, it } from "@effect/vitest";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectMonitorThreads from "./ProjectMonitorThreads.ts";

const read = (shell: Partial<OrchestrationV2ThreadShell> | null) =>
  ProjectMonitorThreads.ProjectMonitorThreads.pipe(
    Effect.flatMap((threads) => threads.get("thread-1")),
    Effect.provide(
      ProjectMonitorThreads.layer.pipe(
        Layer.provide(
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getThreadShell: () => Effect.succeed(shell as OrchestrationV2ThreadShell | null),
          }),
        ),
      ),
    ),
  );

const shell = {
  latestRunId: "run-1",
  status: "completed",
  providerInstanceId: "hermes",
  title: "実装",
} as Partial<OrchestrationV2ThreadShell>;

describe("ProjectMonitorThreads", () => {
  it.effect("tells a running thread from a finished one", () =>
    Effect.gen(function* () {
      expect(yield* read(shell)).toEqual({
        runId: "run-1",
        active: false,
        status: "completed",
        agent: "hermes",
        title: "実装",
      });
      expect((yield* read({ ...shell, status: "running" }))?.active).toBe(true);
      // Background work keeps the thread active after the run itself ended.
      expect((yield* read({ ...shell, activityRunStatus: "running" }))?.active).toBe(true);
      expect(yield* read(null)).toBeNull();
    }),
  );
});

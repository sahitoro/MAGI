// Local-only fork (MAGIv3 / Maestro): mobile / relay agent-activity publishing is permanently disabled.
import type { AgentAwarenessThread } from "../orchestration-v2/ProjectionStore.ts";
import type { EnvironmentId, Project, ThreadId } from "@t3tools/contracts";
import { projectThreadAwarenessV2, subagentAwaitsUser } from "@t3tools/shared/agentAwareness";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";

export class AgentAwarenessRelay extends Context.Service<
  AgentAwarenessRelay,
  {
    readonly publishThread: (threadId: ThreadId) => Effect.Effect<void>;
    readonly drain: Effect.Effect<void>;
    readonly requestCatchUp: () => Effect.Effect<void>;
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/relay/AgentAwarenessRelay") {}

export const makeAgentAwarenessPublishWorker = Effect.fnUntraced(function* <R>(
  publish: (threadId: ThreadId) => Effect.Effect<void, never, R>,
) {
  const queued = new Set<ThreadId>();
  const worker = yield* makeDrainableWorker((threadId: ThreadId) =>
    Effect.sync(() => queued.delete(threadId)).pipe(Effect.andThen(publish(threadId))),
  );
  const enqueue = (threadId: ThreadId) =>
    Effect.suspend(() => {
      if (queued.has(threadId)) return Effect.void;
      queued.add(threadId);
      return worker.enqueue(threadId);
    }).pipe(Effect.uninterruptible);
  return { enqueue, drain: worker.drain };
});

export function resolveAgentAwarenessRelayActiveThreadIds(input: {
  readonly environmentId: EnvironmentId;
  readonly startedAt: number;
  readonly projects: ReadonlyArray<Pick<Project, "id" | "title">>;
  readonly threads: ReadonlyArray<AgentAwarenessThread>;
}): ReadonlyArray<ThreadId> {
  const projectById = new Map(input.projects.map((project) => [project.id, project]));
  return input.threads
    .filter((thread) => {
      if (subagentAwaitsUser(thread)) return true;
      const project = projectById.get(thread.projectId);
      if (!project) return false;
      const state = projectThreadAwarenessV2({
        environmentId: input.environmentId,
        project,
        thread,
      });
      return state !== null && state.phase !== "completed" && state.phase !== "failed";
    })
    .map((thread) => thread.id);
}

/** @public */
export const make = Effect.succeed(
  AgentAwarenessRelay.of({
    publishThread: Effect.fn("AgentAwarenessRelay.publishThread")(function* () {}),
    drain: Effect.void,
    requestCatchUp: Effect.fn("AgentAwarenessRelay.requestCatchUp")(function* () {}),
    start: Effect.fn("AgentAwarenessRelay.start")(function* () {}),
  }),
);

export const layer = Layer.effect(AgentAwarenessRelay, make);

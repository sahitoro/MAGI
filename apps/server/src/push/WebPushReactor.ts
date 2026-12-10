import { isDelegatedAppThread, type OrchestrationV2DomainEvent } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as WebPushService from "./WebPushService.ts";

const MAX_SEEN_KEYS = 1000;

function rememberKey(seen: Set<string>, key: string): boolean {
  if (seen.has(key)) return false;
  seen.add(key);
  if (seen.size > MAX_SEEN_KEYS) {
    const oldest = seen.values().next().value;
    if (oldest !== undefined) seen.delete(oldest);
  }
  return true;
}

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const envIdentity = yield* ServerEnvironment.ServerEnvironmentIdentity;
    const webPush = yield* WebPushService.WebPushService;
    const environmentId = yield* envIdentity.getEnvironmentId;
    const seen = new Set<string>();

    const handleEvent = (
      event: OrchestrationV2DomainEvent,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (event.type !== "run.updated" && event.type !== "runtime-request.updated") {
          return;
        }

        const count = yield* webPush.getSubscriptionCount;
        if (count === 0) return;

        if (event.type === "run.updated") {
          const status = event.payload.status;
          if (status !== "completed" && status !== "failed") return;
          if (!rememberKey(seen, `run:${event.payload.id}:${status}`)) return;

          const thread = yield* projections.findThread(event.threadId).pipe(Effect.orElseSucceed(() => null));
          if (!thread || thread.archivedAt !== null || isDelegatedAppThread(thread)) return;

          yield* webPush.sendNotificationToAll({
            title: status === "completed" ? "MAGI — スレッド完了" : "MAGI — スレッド失敗",
            body: thread.title,
            tag: `magi-thread-${thread.id}`,
            url: `/${environmentId}/${thread.id}`,
            kind: status === "completed" ? "completion" : "failed",
          });
          return;
        }

        if (event.type === "runtime-request.updated") {
          if (event.payload.status !== "pending") return;
          if (!rememberKey(seen, `req:${event.payload.id}`)) return;

          const thread = yield* projections.findThread(event.threadId).pipe(Effect.orElseSucceed(() => null));
          if (!thread || thread.archivedAt !== null) return;

          const kind = event.payload.kind;
          const title =
            kind === "user_input"
              ? "MAGI — 入力が必要です"
              : kind === "auth_refresh"
                ? "MAGI — 認証の更新が必要です"
                : "MAGI — 承認が必要です";

          yield* webPush.sendNotificationToAll({
            title,
            body: thread.title,
            tag: `magi-thread-${thread.id}`,
            url: `/${environmentId}/${thread.id}`,
            kind: kind === "user_input" ? "input" : "approval",
          });
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Failed to handle domain event for Web Push", { cause }),
        ),
      );

    yield* forkParked(Stream.runForEach(orchestrator.streamDomainEvents, handleEvent));
  }),
);

// Local-only fork (MAGIv3 / Maestro): server self-update is permanently disabled.
import {
  ServerSelfUpdateError,
  type ServerSelfUpdateCapability,
  type ServerSelfUpdateInput,
  type ServerSelfUpdateProgressEvent,
  type ServerSelfUpdateProgressStage,
  type ServerSelfUpdateResult,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

const DISABLED_REASON = "Automatic server updates are disabled in this local-only build.";

export function resolveServerSelfUpdateCapability(_input: {
  readonly desktopManaged: boolean;
  readonly launcherManaged: boolean;
}): ServerSelfUpdateCapability | null {
  return null;
}

export class ServerSelfUpdate extends Context.Service<
  ServerSelfUpdate,
  {
    readonly update: (
      input: ServerSelfUpdateInput,
      reportProgress?: (
        stage: ServerSelfUpdateProgressStage,
      ) => Effect.Effect<void, ServerSelfUpdateError>,
      onHandoffAccepted?: () => Effect.Effect<void>,
    ) => Effect.Effect<ServerSelfUpdateResult, ServerSelfUpdateError>;
    readonly commitDesktopUpdate: (
      requestId: string,
      onHandoffAccepted?: () => Effect.Effect<void>,
    ) => Effect.Effect<never, ServerSelfUpdateError>;
  }
>()("t3/cloud/selfUpdate/ServerSelfUpdate") {}

export const pruneRuntimesOnStart = Effect.fn("cloud.server_self_update.prune_on_start")(
  function* (_input: { readonly baseDir: string; readonly managed: boolean }) {
    return [] as ReadonlyArray<string>;
  },
);

export function trackSwitchBlockReason(_input: {
  readonly serverVersion: string;
  readonly targetVersion: string;
  readonly databaseMigration?: (() => number | undefined) | number | undefined;
  readonly targetDatabaseMigration?: number | undefined;
}): string | null {
  return DISABLED_REASON;
}

export const make = Effect.fn("cloud.server_self_update.make")(function* () {
  return ServerSelfUpdate.of({
    update: Effect.fn("ServerSelfUpdate.update")(function* () {
      return yield* new ServerSelfUpdateError({ reason: DISABLED_REASON });
    }),
    commitDesktopUpdate: Effect.fn("ServerSelfUpdate.commitDesktopUpdate")(function* () {
      return yield* new ServerSelfUpdateError({ reason: DISABLED_REASON });
    }),
  });
});

export const layer = Layer.effect(ServerSelfUpdate, make());

export const updateProgressStream = (
  selfUpdate: ServerSelfUpdate["Service"],
  input: ServerSelfUpdateInput,
) =>
  Stream.callback<ServerSelfUpdateProgressEvent, ServerSelfUpdateError>((queue) => {
    const offer = (event: ServerSelfUpdateProgressEvent) =>
      Queue.offer(queue, event).pipe(Effect.ignore);

    return selfUpdate
      .update(input, (stage) => offer({ type: "progress", stage }))
      .pipe(
        Effect.flatMap((result) => offer({ type: "complete", result })),
        Effect.catchTags({
          ServerSelfUpdateError: (error) => Queue.fail(queue, error).pipe(Effect.ignore),
        }),
        Effect.andThen(Queue.end(queue).pipe(Effect.ignore)),
        Effect.forkDetach,
      );
  });

// Local-only fork (MAGIv3 / Maestro): desktop auto-update is permanently disabled.
import {
  ServerSelfUpdateError,
  type ServerSelfUpdateProgressStage,
  type ServerSelfUpdateResult,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type * as DesktopTelemetryReceiver from "../resourceTelemetry/DesktopTelemetryReceiver.ts";

const DISABLED_REASON = "Desktop auto-update is disabled in this local-only build.";

export class DesktopAppUpdate extends Context.Service<
  DesktopAppUpdate,
  {
    readonly available: boolean;
    readonly run: (
      reportProgress: (
        stage: ServerSelfUpdateProgressStage,
      ) => Effect.Effect<void, ServerSelfUpdateError>,
      trackSwitch?: DesktopTelemetryReceiver.DesktopTrackSwitch,
    ) => Effect.Effect<ServerSelfUpdateResult, ServerSelfUpdateError>;
    /** Success stops the server; returns only on installation failure or timeout. */
    readonly commit: (
      requestId: string,
      onHandoffAccepted?: () => Effect.Effect<void>,
    ) => Effect.Effect<never, ServerSelfUpdateError>;
  }
>()("t3/desktopUpdate/DesktopAppUpdate") {}

export const make = Effect.fn("desktopUpdate.desktopAppUpdate.make")(function* () {
  return DesktopAppUpdate.of({
    available: false,
    run: Effect.fn("DesktopAppUpdate.run")(function* () {
      return yield* new ServerSelfUpdateError({ reason: DISABLED_REASON });
    }),
    commit: Effect.fn("DesktopAppUpdate.commit")(function* () {
      return yield* new ServerSelfUpdateError({ reason: DISABLED_REASON });
    }),
  });
});

export const layer = Layer.effect(DesktopAppUpdate, make());

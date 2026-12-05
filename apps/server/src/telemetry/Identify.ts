// Local-only fork (MAGIv3 / Maestro): install identifier collection and
// external owner attribution are permanently disabled.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/**
 * Who an install belongs to, from strongest to weakest. Kept as schema/type
 * exports for contract compatibility; never populated in local-only mode.
 */
export const TelemetryOwnerSource = Schema.Literals(["connect", "device"]);
export type TelemetryOwnerSource = typeof TelemetryOwnerSource.Type;

export interface TelemetryOwner {
  readonly source: TelemetryOwnerSource;
  /** `hashTelemetryId` of the source's raw id. */
  readonly ownerId: string;
}

export class TelemetryAnonymousIdGenerationError extends Schema.TaggedError<TelemetryAnonymousIdGenerationError>()(
  "TelemetryAnonymousIdGenerationError",
  {
    filePath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to generate anonymous telemetry identity for '${this.filePath}'.`;
  }
}

export class TelemetryAnonymousIdPersistenceError extends Schema.TaggedError<TelemetryAnonymousIdPersistenceError>()(
  "TelemetryAnonymousIdPersistenceError",
  {
    filePath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to persist anonymous telemetry identity at '${this.filePath}'.`;
  }
}

/**
 * Always returns null ids without reading or creating any on-disk anonymous id.
 */
export const getTelemetryIdentity = Effect.succeed({
  distinctId: null as string | null,
  installId: null as string | null,
});

/**
 * Always returns an empty list: no cloud/device owners are collected.
 */
export const getServerOwners: Effect.Effect<ReadonlyArray<TelemetryOwner>> = Effect.succeed([]);

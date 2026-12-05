import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";

import * as CloudLink from "../cloud/CloudLink.ts";
import * as ManagedEndpointRuntime from "../cloud/ManagedEndpointRuntime.ts";
import * as NpmRelease from "../cloud/npmRelease.ts";
import { resolveRelayClientTracingConfig } from "../cloud/publicConfig.ts";
import * as ServerSelfUpdate from "../cloud/selfUpdate.ts";
import * as DesktopAppUpdate from "../desktopUpdate/DesktopAppUpdate.ts";
import * as FeedbackStore from "../feedback/FeedbackStore.ts";
import * as AgentAwarenessRelay from "../relay/AgentAwarenessRelay.ts";
import * as AnalyticsService from "./AnalyticsService.ts";
import { getServerOwners, getTelemetryIdentity } from "./Identify.ts";

describe("Local-only fork runtime guards (MAGIv3 / Maestro)", () => {
  it.effect("AnalyticsService is a pure No-op and never queues events", () =>
    Effect.gen(function* () {
      const analytics = yield* AnalyticsService.AnalyticsService;
      const recorded = yield* analytics.record("test.event", { foo: "bar" });
      assert.strictEqual(recorded, false);
      yield* analytics.recordOwners([{ source: "connect", ownerId: "hash" }], "server");
      yield* analytics.flush;
    }).pipe(Effect.provide(AnalyticsService.layer)),
  );

  it.effect("Identify never creates or returns install ids or owners", () =>
    Effect.gen(function* () {
      const identity = yield* getTelemetryIdentity;
      assert.deepStrictEqual(identity, { distinctId: null, installId: null });
      const owners = yield* getServerOwners;
      assert.deepStrictEqual(owners, []);
    }),
  );

  it.effect("FeedbackStore permanently rejects agent feedback submission", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(FeedbackStore.allowedBy("on-request", true, "mcp"));
      assert.isTrue(Exit.isFailure(exit));
    }),
  );

  it.effect("AgentAwarenessRelay is a pure No-op", () =>
    Effect.gen(function* () {
      const relay = yield* AgentAwarenessRelay.AgentAwarenessRelay;
      yield* relay.requestCatchUp();
      yield* relay.drain;
    }).pipe(Effect.provide(AgentAwarenessRelay.layer)),
  );

  it.effect("CloudLink always reports unlinked and ManagedEndpointRuntime stays disabled", () =>
    Effect.gen(function* () {
      const cloud = yield* CloudLink.CloudLink;
      const state = yield* cloud.linkState();
      assert.strictEqual(state.linked, false);
      assert.strictEqual(state.publishAgentActivity, false);
      assert.strictEqual(yield* cloud.reconcileDesiredLinkIfStillDesired("http://127.0.0.1:3773"), null);

      const runtime = yield* ManagedEndpointRuntime.CloudManagedEndpointRuntime;
      const status = yield* runtime.applyConfig(null);
      assert.deepStrictEqual(status, { status: "disabled" });
      assert.strictEqual(yield* runtime.inspectConnector, null);
    }).pipe(Effect.provide(Layer.mergeAll(CloudLink.layer, ManagedEndpointRuntime.layer))),
  );

  it.effect("Relay OTLP tracing, npm release checks, and auto-updates are disabled", () =>
    Effect.gen(function* () {
      assert.strictEqual(
        resolveRelayClientTracingConfig({
          T3CODE_RELAY_CLIENT_OTLP_TRACES_URL: "https://example.com/v1/traces",
          T3CODE_RELAY_CLIENT_OTLP_TRACES_DATASET: "ds",
          T3CODE_RELAY_CLIENT_OTLP_TRACES_TOKEN: "tok",
        }),
        null,
      );
      assert.strictEqual(
        ServerSelfUpdate.resolveServerSelfUpdateCapability({
          desktopManaged: true,
          launcherManaged: true,
        }),
        null,
      );
      const npm = yield* NpmRelease.NpmRelease;
      assert.strictEqual(yield* npm.get({ spec: "latest" }), null);

      const desktopUpdate = yield* DesktopAppUpdate.DesktopAppUpdate;
      assert.strictEqual(desktopUpdate.available, false);
    }).pipe(Effect.provide(Layer.mergeAll(NpmRelease.layer, DesktopAppUpdate.layer))),
  );
});

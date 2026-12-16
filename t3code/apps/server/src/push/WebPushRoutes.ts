import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { authenticateRawRouteWithScope } from "../http.ts";
import * as WebPushService from "./WebPushService.ts";

interface SubscribeBody {
  readonly endpoint: string;
  readonly expirationTime?: number | null;
  readonly keys: {
    readonly p256dh: string;
    readonly auth: string;
  };
  readonly userAgent?: string;
}

export function isPushEndpoint(value: string): boolean {
  if (value.length > 4096 || !value.startsWith("https://")) return false;
  const url = URL.parse(value);
  if (!url || url.username || url.password || url.protocol !== "https:") return false;
  const host = url.hostname.replace(/\.$/, "");
  // Push providers use DNS names. Reject all IP literals, including mapped IPv6.
  return (
    host.includes(".") &&
    !host.includes(":") &&
    !/^\d+(\.\d+){3}$/.test(host) &&
    !/\.(localhost|local|internal)$/.test(host)
  );
}

function parseSubscribeBody(raw: unknown): SubscribeBody | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.endpoint !== "string" || !isPushEndpoint(record.endpoint)) {
    return null;
  }
  const keys = record.keys;
  if (!keys || typeof keys !== "object") return null;
  const keysRecord = keys as Record<string, unknown>;
  if (typeof keysRecord.p256dh !== "string" || typeof keysRecord.auth !== "string") {
    return null;
  }
  if (!keysRecord.p256dh || !keysRecord.auth) return null;
  const expirationTime =
    typeof record.expirationTime === "number" && Number.isFinite(record.expirationTime)
      ? record.expirationTime
      : null;
  const userAgent =
    typeof record.userAgent === "string" ? record.userAgent.slice(0, 512) : undefined;
  return {
    endpoint: record.endpoint,
    expirationTime,
    keys: {
      p256dh: keysRecord.p256dh,
      auth: keysRecord.auth,
    },
    ...(userAgent ? { userAgent } : {}),
  };
}

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const push = yield* WebPushService.WebPushService;

    const statusRoute = HttpRouter.add(
      "GET",
      "/api/magi/push/status",
      Effect.gen(function* () {
        yield* authenticateRawRouteWithScope(AuthOrchestrationReadScope);
        const publicKey = yield* push.getPublicKey;
        const subscriptionCount = yield* push.getSubscriptionCount;
        return HttpServerResponse.jsonUnsafe({ publicKey, subscriptionCount });
      }),
    );

    const subscribeRoute = HttpRouter.add(
      "POST",
      "/api/magi/push/subscribe",
      Effect.gen(function* () {
        yield* authenticateRawRouteWithScope(AuthOrchestrationOperateScope);
        const request = yield* HttpServerRequest.HttpServerRequest;
        const raw = yield* request.json.pipe(Effect.orElseSucceed(() => null));
        const body = parseSubscribeBody(raw);
        if (!body) {
          return HttpServerResponse.jsonUnsafe(
            { error: "Invalid push subscription payload" },
            { status: 400 },
          );
        }
        if (!(yield* push.subscribe(body))) {
          return HttpServerResponse.jsonUnsafe(
            { error: "Push subscription limit reached" },
            { status: 429 },
          );
        }
        const subscriptionCount = yield* push.getSubscriptionCount;
        return HttpServerResponse.jsonUnsafe({ ok: true, subscriptionCount });
      }),
    );

    const unsubscribeRoute = HttpRouter.add(
      "POST",
      "/api/magi/push/unsubscribe",
      Effect.gen(function* () {
        yield* authenticateRawRouteWithScope(AuthOrchestrationOperateScope);
        const request = yield* HttpServerRequest.HttpServerRequest;
        const raw = yield* request.json.pipe(Effect.orElseSucceed(() => null));
        const endpoint =
          raw &&
          typeof raw === "object" &&
          typeof (raw as { endpoint?: unknown }).endpoint === "string"
            ? (raw as { endpoint: string }).endpoint
            : null;
        if (!endpoint) {
          return HttpServerResponse.jsonUnsafe({ error: "Missing endpoint" }, { status: 400 });
        }
        const removed = yield* push.unsubscribe(endpoint);
        const subscriptionCount = yield* push.getSubscriptionCount;
        return HttpServerResponse.jsonUnsafe({ ok: true, removed, subscriptionCount });
      }),
    );

    const testRoute = HttpRouter.add(
      "POST",
      "/api/magi/push/test",
      Effect.gen(function* () {
        yield* authenticateRawRouteWithScope(AuthOrchestrationOperateScope);
        const summary = yield* push.sendNotificationToAll({
          title: "MAGI",
          body: "iPhone Web Push 通知のテストです。",
          tag: "magi-push-test",
          url: "/",
          kind: "test",
        });
        return HttpServerResponse.jsonUnsafe({ ok: true, ...summary });
      }),
    );

    return Layer.mergeAll(statusRoute, subscribeRoute, unsubscribeRoute, testRoute);
  }),
);

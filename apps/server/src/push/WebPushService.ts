// @effect-diagnostics nodeBuiltinImport:off
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as webpush from "web-push";

import * as ServerConfig from "../config.ts";

export interface StoredPushSubscription {
  readonly endpoint: string;
  readonly expirationTime: number | null;
  readonly keys: {
    readonly p256dh: string;
    readonly auth: string;
  };
  readonly userAgent?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface WebPushPayload {
  readonly title: string;
  readonly body: string;
  readonly tag?: string;
  readonly url?: string;
  readonly kind?: "completion" | "failed" | "approval" | "input" | "test";
}

export interface WebPushSendSummary {
  readonly sent: number;
  readonly failed: number;
  readonly removed: number;
}

interface VapidKeysFile {
  readonly publicKey: string;
  readonly privateKey: string;
}

const VAPID_SUBJECT = process.env.MAGI_VAPID_SUBJECT || "mailto:magi@example.com";
const PUSH_TTL_SECONDS = 60 * 60;

function writeJsonAtomic(filePath: string, value: unknown, mode?: number): void {
  const dir = path.dirname(filePath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${filePath}.${randomUUID()}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(value, null, 2), "utf8");
  if (mode !== undefined) {
    try {
      chmodSync(tmpPath, mode);
    } catch {
      // Windows ignores POSIX mode bits; best-effort.
    }
  }
  renameSync(tmpPath, filePath);
}

function loadOrCreateVapidKeys(vapidPath: string): VapidKeysFile {
  if (existsSync(vapidPath)) {
    try {
      const parsed = JSON.parse(readFileSync(vapidPath, "utf8")) as Partial<VapidKeysFile>;
      if (typeof parsed.publicKey === "string" && typeof parsed.privateKey === "string") {
        return { publicKey: parsed.publicKey, privateKey: parsed.privateKey };
      }
    } catch {
      // Fall through to regenerate if corrupted.
    }
  }
  const generated = webpush.generateVAPIDKeys();
  const keys: VapidKeysFile = {
    publicKey: generated.publicKey,
    privateKey: generated.privateKey,
  };
  writeJsonAtomic(vapidPath, keys, 0o600);
  return keys;
}

function loadSubscriptions(subscriptionsPath: string): Map<string, StoredPushSubscription> {
  const map = new Map<string, StoredPushSubscription>();
  if (!existsSync(subscriptionsPath)) return map;
  try {
    const raw = JSON.parse(readFileSync(subscriptionsPath, "utf8"));
    if (!Array.isArray(raw)) return map;
    for (const item of raw) {
      if (
        item &&
        typeof item === "object" &&
        typeof item.endpoint === "string" &&
        item.keys &&
        typeof item.keys.p256dh === "string" &&
        typeof item.keys.auth === "string"
      ) {
        map.set(item.endpoint, item as StoredPushSubscription);
      }
    }
  } catch {
    // Ignore malformed subscriptions file.
  }
  return map;
}

export class WebPushService extends Context.Service<
  WebPushService,
  {
    readonly getPublicKey: Effect.Effect<string>;
    readonly getSubscriptionCount: Effect.Effect<number>;
    readonly hasEndpoint: (endpoint: string) => Effect.Effect<boolean>;
    readonly subscribe: (input: {
      readonly endpoint: string;
      readonly expirationTime?: number | null;
      readonly keys: { readonly p256dh: string; readonly auth: string };
      readonly userAgent?: string;
    }) => Effect.Effect<boolean>;
    readonly unsubscribe: (endpoint: string) => Effect.Effect<boolean>;
    readonly sendNotificationToAll: (payload: WebPushPayload) => Effect.Effect<WebPushSendSummary>;
  }
>()("t3/push/WebPushService") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const pushDir = path.join(config.baseDir, "push");
  const vapidPath = path.join(pushDir, "vapid.json");
  const subscriptionsPath = path.join(pushDir, "subscriptions.json");

  const vapid = loadOrCreateVapidKeys(vapidPath);
  webpush.setVapidDetails(VAPID_SUBJECT, vapid.publicKey, vapid.privateKey);

  const subscriptions = loadSubscriptions(subscriptionsPath);

  const persistSubscriptions = () => {
    writeJsonAtomic(subscriptionsPath, Array.from(subscriptions.values()), 0o600);
  };

  const subscribe: WebPushService["Service"]["subscribe"] = Effect.fn("WebPushService.subscribe")(
    function* (input) {
      const now = DateTime.formatIso(yield* DateTime.now);
      const existing = subscriptions.get(input.endpoint);
      if (!existing && subscriptions.size >= 64) return false;
      subscriptions.set(input.endpoint, {
        endpoint: input.endpoint,
        expirationTime: input.expirationTime ?? null,
        keys: {
          p256dh: input.keys.p256dh,
          auth: input.keys.auth,
        },
        ...(input.userAgent ? { userAgent: input.userAgent } : {}),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      });
      persistSubscriptions();
      return true;
    },
  );

  const unsubscribe: WebPushService["Service"]["unsubscribe"] = (endpoint) =>
    Effect.sync(() => {
      const existed = subscriptions.delete(endpoint);
      if (existed) persistSubscriptions();
      return existed;
    });

  const sendNotificationToAll: WebPushService["Service"]["sendNotificationToAll"] = Effect.fn(
    "WebPushService.sendNotificationToAll",
  )(function* (payload) {
    const entries = Array.from(subscriptions.values());
    if (entries.length === 0) {
      return { sent: 0, failed: 0, removed: 0 };
    }

    const serialized = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(
      payload,
    ).pipe(Effect.orDie);
    let sent = 0;
    let failed = 0;
    let removed = 0;
    let dirty = false;

    yield* Effect.forEach(
      entries,
      (sub) =>
        Effect.tryPromise({
          try: () =>
            webpush.sendNotification(
              {
                endpoint: sub.endpoint,
                expirationTime: sub.expirationTime,
                keys: sub.keys,
              },
              serialized,
              { TTL: PUSH_TTL_SECONDS },
            ),
          catch: (cause) => ({ _tag: "WebPushSendError" as const, cause }),
        }).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              sent += 1;
            }),
          ),
          Effect.catch(({ cause: error }) =>
            Effect.gen(function* () {
              const statusCode =
                typeof error === "object" &&
                error !== null &&
                "statusCode" in error &&
                typeof (error as { statusCode?: unknown }).statusCode === "number"
                  ? (error as { statusCode: number }).statusCode
                  : undefined;
              if (statusCode === 404 || statusCode === 410) {
                if (subscriptions.delete(sub.endpoint)) {
                  dirty = true;
                  removed += 1;
                }
                return;
              }
              failed += 1;
              yield* Effect.logWarning("Failed to send Web Push notification", {
                endpoint: sub.endpoint,
                statusCode,
                error,
              });
            }),
          ),
        ),
      { concurrency: 8 },
    );

    if (dirty) {
      persistSubscriptions();
    }
    return { sent, failed, removed };
  });

  return WebPushService.of({
    getPublicKey: Effect.succeed(vapid.publicKey),
    getSubscriptionCount: Effect.sync(() => subscriptions.size),
    hasEndpoint: Effect.fn("WebPushService.hasEndpoint")((endpoint: string) =>
      Effect.sync(() => subscriptions.has(endpoint)),
    ),
    subscribe,
    unsubscribe,
    sendNotificationToAll,
  });
});

export const layer = Layer.effect(WebPushService, make);

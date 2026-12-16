const SW_URL = "/sw.js";

export function isWebPushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    window.isSecureContext &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    typeof Notification !== "undefined"
  );
}

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padded = (base64 + "=".repeat((4 - (base64.length % 4)) % 4))
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  const raw = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function postJson(path: string, body: unknown): Promise<unknown> {
  const response = await fetch(path, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${path} failed: ${response.status}`);
  return response.json();
}

async function getPublicKey(): Promise<string> {
  const response = await fetch("/api/magi/push/status", { credentials: "include" });
  if (!response.ok) throw new Error(`push status failed: ${response.status}`);
  const json = (await response.json()) as { publicKey: string };
  return json.publicKey;
}

export async function getCurrentPushSubscription(): Promise<PushSubscription | null> {
  if (!isWebPushSupported()) return null;
  const registration = await navigator.serviceWorker.getRegistration(SW_URL);
  return (await registration?.pushManager.getSubscription()) ?? null;
}

export async function enableWebPush(): Promise<void> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("permission-denied");
  const registration = await navigator.serviceWorker.register(SW_URL, { scope: "/" });
  await navigator.serviceWorker.ready;
  const publicKey = await getPublicKey();
  const applicationServerKey = urlBase64ToUint8Array(publicKey);
  let existing = await registration.pushManager.getSubscription();
  if (existing) {
    const key = new Uint8Array(existing.options.applicationServerKey ?? new ArrayBuffer(0));
    if (
      key.length !== applicationServerKey.length ||
      key.some((byte, i) => byte !== applicationServerKey[i])
    ) {
      await existing.unsubscribe();
      existing = null;
    }
  }
  const subscription =
    existing ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey,
    }));
  try {
    await postJson("/api/magi/push/subscribe", {
      ...subscription.toJSON(),
      userAgent: navigator.userAgent,
    });
  } catch (error) {
    // A local subscription alone cannot receive messages from this server.
    if (!existing) await subscription.unsubscribe().catch(() => false);
    throw error;
  }
}

export async function disableWebPush(): Promise<void> {
  const subscription = await getCurrentPushSubscription();
  if (!subscription) return;
  try {
    await postJson("/api/magi/push/unsubscribe", { endpoint: subscription.endpoint });
  } finally {
    await subscription.unsubscribe();
  }
}

export async function sendTestWebPush(): Promise<void> {
  const result = (await postJson("/api/magi/push/test", {})) as {
    sent: number;
    failed: number;
    removed: number;
  };
  if (!result.sent) throw new Error("push-delivery-failed");
}

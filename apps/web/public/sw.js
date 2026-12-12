// MAGI Web Push service worker (iOS 16.4+ home-screen PWAs and desktop browsers).
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  const title = data.title || "MAGI";
  event.waitUntil(
    self.registration.showNotification(title, {
      body: data.body || "",
      tag: data.tag,
      icon: "/magi-192.png",
      badge: "/magi-192.png",
      data: { url: data.url || "/" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const home = self.location.origin + "/";
  const path = event.notification.data?.url;
  const url =
    typeof path === "string" && /^\/(?![\\/])/.test(path) ? new URL(path, home) : new URL(home);
  const target = url.origin === self.location.origin ? url.href : home;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windows) {
        if (client.url === target) {
          return client.focus();
        }
      }
      for (const client of windows) {
        if (new URL(client.url).origin !== self.location.origin || !client.navigate) continue;
        const opened = await client.navigate(target).catch(() => null);
        if (opened) return opened.focus();
      }
      await self.clients.openWindow(target);
    })(),
  );
});

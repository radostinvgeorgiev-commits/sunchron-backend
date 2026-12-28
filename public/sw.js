// Minimal service worker: makes NovariumAI installable and shows a friendly
// page when there is no connection. It never caches the app, the API or any
// personal data, so updates always arrive immediately.
const OFFLINE_CACHE = "novarium-offline-v1";
const OFFLINE_URL = "/offline.html";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(OFFLINE_CACHE).then((cache) => cache.addAll([OFFLINE_URL, "/icon-192.png"])),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((key) => key !== OFFLINE_CACHE).map((key) => caches.delete(key))),
    ),
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate") return;
  event.respondWith(
    fetch(event.request).catch(() => caches.match(OFFLINE_URL)),
  );
});

// Notification payload is deliberately generic; never trust remote content
// to appear on the lock screen or to open a deep link/accept a call.
self.addEventListener("push", (event) => {
  event.waitUntil(self.registration.showNotification("NovariumAI", {
    body: "Имаш ново известие. Отвори приложението.",
    icon: "/icon-192.png",
    badge: "/icon-192.png",
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        try {
          if (new URL(client.url).origin === self.location.origin && typeof client.focus === "function") return client.focus();
        } catch {}
      }
      return self.clients.openWindow(new URL("/", self.location.origin).href);
    }),
  );
});

// Replaces the retired Chat app's service worker. Browsers that still have
// the old one fetch this on their next visit. It removes itself and sends
// open pages home.
self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const scope = self.registration.scope;
      // Registry shares this origin, so only this scope's caches go.
      const names = await caches.keys();
      await Promise.all(
        names.filter((name) => name.endsWith(scope)).map((name) => caches.delete(name)),
      );
      await self.clients.claim();
      await self.registration.unregister();
      const pages = await self.clients.matchAll({ type: "window" });
      // Not awaited: navigation waits for activation to finish.
      for (const page of pages) page.navigate("/").catch(() => {});
    })(),
  );
});

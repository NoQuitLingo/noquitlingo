// Retire the old app worker on the apex domain without deleting stored data.
// The landing page never registers a worker; the app subdomain keeps its own.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => {
  event.waitUntil(
    self.clients.claim().then(() => self.registration.unregister()),
  );
});

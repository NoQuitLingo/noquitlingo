// Only these three names were owned by the retired Workbox runtime routes.
// Exact matching is intentional: scoped explicit downloads and other apps' caches
// must survive. Never replace this with prefix-based or whole-origin cleanup.
self.addEventListener("activate", (event) => {
  event.waitUntil(
    Promise.all(
      ["podcast-api-cache", "images-cache", "podcast-audio-cache"].map((name) =>
        caches.delete(name),
      ),
    ),
  );
});

import type { Page } from "@playwright/test";

/** Seed through the current runtime owner, never a duplicated JWT/hash formula. */
export async function seedPodcastOfflineFixture(
  page: Page,
  episodeId: number,
  options: { audioBase64?: string; includeInDownloads?: boolean } = {},
) {
  await page.route("**/__podcast-offline-seed__", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><title>Podcast offline fixture</title>
        <script type="module">
          import RefreshRuntime from "/@react-refresh";
          RefreshRuntime.injectIntoGlobalHook(window);
          window.$RefreshReg$ = () => {};
          window.$RefreshSig$ = () => (type) => type;
          window.__vite_plugin_react_preamble_installed__ = true;
        </script>`,
    }),
  );
  await page.goto("/__podcast-offline-seed__");
  await page.evaluate(
    async ({ episodeId, audioBase64, includeInDownloads }) => {
      const authPath = "/src/api/auth.ts";
      const scopePath = "/src/utils/podcastOfflineScope.ts";
      const identityPath = "/src/utils/podcastOfflineIdentity.ts";
      const auth = (await import(
        /* @vite-ignore */ authPath
      )) as typeof import("../../src/api/auth");
      const scope = (await import(
        /* @vite-ignore */ scopePath
      )) as typeof import("../../src/utils/podcastOfflineScope");
      const identity = (await import(
        /* @vite-ignore */ identityPath
      )) as typeof import("../../src/utils/podcastOfflineIdentity");
      auth.initializeAuthBaseUrlFromStorage();
      if (includeInDownloads) {
        localStorage.setItem(
          scope.buildScopedStorageKey("offline_episodes"),
          JSON.stringify([episodeId]),
        );
      }
      if (audioBase64) {
        const bytes = Uint8Array.from(atob(audioBase64), (value) =>
          value.charCodeAt(0),
        );
        const cache = await caches.open(
          scope.buildScopedCacheName("podcast-audio-cache"),
        );
        const key = identity.getPodcastEpisodeOfflineKey(episodeId);
        if (!key) throw new Error("Offline fixture requires a bound account");
        await cache.put(
          key,
          new Response(bytes, {
            headers: {
              "Content-Length": String(bytes.byteLength),
              "Content-Type": "audio/webm",
            },
          }),
        );
      }
    },
    { episodeId, ...options },
  );
}

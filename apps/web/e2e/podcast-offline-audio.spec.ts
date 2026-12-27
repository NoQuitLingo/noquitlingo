import { expect, test } from "@playwright/test";
import { fulfillClientCapabilitiesRoute } from "./helpers/apiMock";

for (const useProxy of [false, true]) {
  test(`${useProxy ? "server-routed" : "direct"} downloads survive reload without provider credentials and support Range`, async ({
    page,
  }) => {
    await page.route("**/offline-audio-fixture", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html><body>Owned offline audio
            <script type="module">
              import RefreshRuntime from "/@react-refresh";
              RefreshRuntime.injectIntoGlobalHook(window);
              window.$RefreshReg$ = () => {};
              window.$RefreshSig$ = () => (type) => type;
              window.__vite_plugin_react_preamble_installed__ = true;
            </script>
          </body></html>`,
      }),
    );
    const publisherAudioUrl =
      "https://podcast-audio.test/fixture-provider-audio?signature=private";
    const proxyAudioPath = "/api/podcast/episode/42/download";
    if (useProxy) {
      await page.route("**/api/client-capabilities", async (route) => {
        expect(
          await fulfillClientCapabilitiesRoute(
            route,
            new URL(route.request().url()),
          ),
        ).toBe(true);
      });
    }
    const networkReads: string[] = [];
    await page.route(
      (url) =>
        url.href === publisherAudioUrl || url.pathname === proxyAudioPath,
      (route) => {
        networkReads.push(new URL(route.request().url()).pathname);
        return route.fulfill({
          body: route.request().method() === "HEAD" ? "" : "0123456789",
          headers: {
            "Content-Type": "audio/mpeg",
            "Cache-Control": "no-store",
            "Access-Control-Allow-Origin": "*",
          },
        });
      },
    );
    await page.goto("/offline-audio-fixture");
    const accountIds = await page.evaluate(
      async ({ proxy, publisherAudioUrl }) => {
        const authPath = "/src/api/auth.ts";
        const accountsPath = "/src/auth/accountProfiles.ts";
        const offlinePath = "/src/utils/offline.ts";
        const auth = (await import(
          /* @vite-ignore */ authPath
        )) as typeof import("../src/api/auth");
        const accounts = (await import(
          /* @vite-ignore */ accountsPath
        )) as typeof import("../src/auth/accountProfiles");
        const offline = (await import(
          /* @vite-ignore */ offlinePath
        )) as typeof import("../src/utils/offline");
        const a = accounts.createOrUpdateAccountProfile({
          email: "offline-a@test.invalid",
          backendBaseUrl: location.origin,
        });
        const b = accounts.createOrUpdateAccountProfile({
          email: "offline-b@test.invalid",
          backendBaseUrl: location.origin,
        });
        for (const account of [a, b]) {
          auth.activateAccountById(account.id);
          await auth.setAccessToken(
            `fixture.${btoa(JSON.stringify({ sub: "shared-token-subject", exp: Math.floor(Date.now() / 1000) + 3600 }))}.signature`,
            3600,
          );
        }
        auth.activateAccountById(a.id);
        if (proxy) {
          // This standalone fixture lacks AuthProvider; admit its active scope
          // through the same cache owner the application uses.
          const cachePath = "/src/lib/webClientCache.ts";
          const { getWebClientCache } = (await import(
            /* @vite-ignore */ cachePath
          )) as typeof import("../src/lib/webClientCache");
          getWebClientCache().setScope(auth.getAuthSessionScope());
        }
        await offline.downloadEpisodeForOffline(
          42,
          publisherAudioUrl,
          undefined,
          null,
          null,
          proxy,
        );
        return { a: a.id, b: b.id };
      },
      { proxy: useProxy, publisherAudioUrl },
    );
    expect(networkReads.length).toBeGreaterThanOrEqual(2);
    expect([...new Set(networkReads)]).toEqual([
      useProxy ? proxyAudioPath : new URL(publisherAudioUrl).pathname,
    ]);
    const readsAfterDownload = networkReads.length;
    await page.reload();
    const result = await page.evaluate(async (ids) => {
      const authPath = "/src/api/auth.ts";
      const offlinePath = "/src/utils/offline.ts";
      const sourcePath = "/src/views/player/podcastAudioSource.ts";
      const auth = (await import(
        /* @vite-ignore */ authPath
      )) as typeof import("../src/api/auth");
      const offline = (await import(
        /* @vite-ignore */ offlinePath
      )) as typeof import("../src/utils/offline");
      const source = (await import(
        /* @vite-ignore */ sourcePath
      )) as typeof import("../src/views/player/podcastAudioSource");
      auth.activateAccountById(ids.a);
      const local = await source.resolvePodcastAudioSource(42, "");
      const response = await fetch(local.audioUrl, {
        headers: { Range: "bytes=2-5" },
      });
      const range = {
        status: response.status,
        text: await response.text(),
        contentRange: response.headers.get("Content-Range"),
      };
      if (local.ownedObjectUrl) URL.revokeObjectURL(local.ownedObjectUrl);
      const idsA = offline.getOfflineEpisodeIds();
      const keys = (
        await Promise.all(
          (await caches.keys())
            .filter((name) => name.startsWith("podcast-audio-cache::"))
            .map(async (name) =>
              (await (await caches.open(name)).keys()).map(
                (request) => request.url,
              ),
            ),
        )
      ).flat();
      auth.activateAccountById(ids.b);
      const other = await source.resolvePodcastAudioSource(42, "");
      const idsB = offline.getOfflineEpisodeIds();
      await offline.clearPodcastCache();
      auth.activateAccountById(ids.a);
      const retained = await source.resolvePodcastAudioSource(42, "");
      const retainedBody = await (await fetch(retained.audioUrl)).text();
      if (retained.ownedObjectUrl) URL.revokeObjectURL(retained.ownedObjectUrl);
      return {
        range,
        idsA,
        idsB,
        retainedBody,
        other: other.audioUrl,
        keys,
      };
    }, accountIds);
    expect(result.range).toEqual({
      status: 206,
      text: "2345",
      contentRange: "bytes 2-5/10",
    });
    expect(result.idsA).toEqual([42]);
    expect(result.idsB).toEqual([]);
    expect(result.other).toBe("");
    expect(result.retainedBody).toBe("0123456789");
    expect(result.keys).toHaveLength(1);
    expect(result.keys[0]).toContain("/__noquitlingo_offline__/podcast/");
    expect(result.keys[0]).not.toMatch(
      /signature|private|fixture-provider-audio/,
    );
    expect(networkReads).toHaveLength(readsAfterDownload);
  });
}

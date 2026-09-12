import { expect, test, type Page } from "@playwright/test";
import { resolve } from "node:path";
import type { MediaStorage } from "@lumoralingo/shared/client-cache";

type MediaWindow = typeof window & {
  mediaStorage: MediaStorage & { close(): void };
};
async function initialize(page: Page) {
  await page.route("**/client-media-storage-fixture", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><html><body>Media storage fixture</body></html>",
    }),
  );
  await page.goto("/client-media-storage-fixture");
  await page.evaluate(async () => {
    const path = "/src/lib/webMediaStorage.ts";
    const { createWebMediaStorage } = (await import(
      /* @vite-ignore */ path
    )) as typeof import("../src/lib/webMediaStorage");
    (window as MediaWindow).mediaStorage = await createWebMediaStorage();
  });
}

test("real Cache Storage/IndexedDB restore images across reload and fence account cleanup", async ({
  page,
  context,
}) => {
  await initialize(page);
  await page.evaluate(async () => {
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
    const now = Date.now();
    const storage = (window as MediaWindow).mediaStorage;
    await storage.commit(
      {
        scope: "alice",
        key: "a".repeat(64),
        mime: "image/png",
        bytes: bytes.length,
        validatedAt: now,
        accessedAt: now,
        retainUntil: now + 60_000,
        etag: '"cover-1"',
      },
      bytes,
      0,
      now,
    );
    const downloads = await caches.open("podcast-audio-cache::alice");
    await downloads.put("/explicit-download", new Response("audio"));
    storage.close();
  });
  await initialize(page);
  const image = await page.evaluate(async () => {
    const read = await (window as MediaWindow).mediaStorage.read(
      "alice",
      "a".repeat(64),
      Date.now(),
    );
    const bytes = read.file
      ? [...new Uint8Array(await (await fetch(read.file.uri)).arrayBuffer())]
      : null;
    read.file?.release();
    return { bytes, etag: read.entry?.etag, generation: read.generation };
  });
  expect(image).toEqual({
    bytes: [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0],
    etag: '"cover-1"',
    generation: 0,
  });
  const peer = await context.newPage();
  await initialize(peer);
  await peer.evaluate(() =>
    (window as MediaWindow).mediaStorage.invalidate("alice"),
  );
  const cleared = await page.evaluate(async () => {
    const storage = (window as MediaWindow).mediaStorage;
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
    const now = Date.now();
    const result = await storage.commit(
      {
        scope: "alice",
        key: "a".repeat(64),
        mime: "image/png",
        bytes: bytes.length,
        validatedAt: now,
        accessedAt: now,
        retainUntil: now + 60_000,
      },
      bytes,
      0,
      now,
    );
    return {
      result,
      usage: await storage.usage(),
      files: (
        await (await caches.open("lumoralingo-client-media-files-v1")).keys()
      ).length,
      download: await (
        await (
          await caches.open("podcast-audio-cache::alice")
        ).match("/explicit-download")
      )?.text(),
    };
  });
  expect(cleared).toEqual({
    result: "obsolete",
    usage: { entries: 0, bytes: 0 },
    files: 0,
    download: "audio",
  });
});

test("two tabs serialize publication and repair through the actual Web Lock", async ({
  page,
  context,
}) => {
  await initialize(page);
  const peer = await context.newPage();
  await initialize(peer);
  const write = (page: Page, scope: string) =>
    page.evaluate(async (scope) => {
      const storage = (window as MediaWindow).mediaStorage;
      const bytes = new Uint8Array([
        137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0,
      ]);
      for (let i = 0; i < 12; i++) {
        const now = Date.now();
        await storage.commit(
          {
            scope,
            key: i.toString(16).padStart(64, "0"),
            mime: "image/png",
            bytes: bytes.length,
            validatedAt: now,
            accessedAt: now,
            retainUntil: now + 60_000,
          },
          bytes,
          0,
          now,
        );
        await storage.repair(now);
      }
    }, scope);
  await Promise.all([write(page, "alice"), write(peer, "bob")]);
  const retained = await page.evaluate(async () => {
    const storage = (window as MediaWindow).mediaStorage;
    let readable = 0;
    for (const scope of ["alice", "bob"])
      for (let i = 0; i < 12; i++) {
        const read = await storage.read(
          scope,
          i.toString(16).padStart(64, "0"),
          Date.now(),
        );
        if (read.file) readable++;
        read.file?.release();
      }
    return { readable, usage: await storage.usage() };
  });
  expect(retained).toEqual({
    readable: 24,
    usage: { entries: 24, bytes: 288 },
  });
});

test("unchanged 200 and 304 preserve the same Blob URI through real storage and all live leases", async ({
  page,
}) => {
  await initialize(page);
  const observed = await page.evaluate(
    async (modulePath) => {
      const { MediaReadCache } = (await import(
        /* @vite-ignore */ modulePath
      )) as typeof import("../../../packages/shared/src/clientCache/media/mediaReadCache");
      const storage = (window as MediaWindow).mediaStorage;
      let now = Date.now();
      const cache = new MediaReadCache(storage, () => now);
      cache.setScope("alice");
      const key = "a".repeat(64);
      const bytes = Uint8Array.from(
        atob(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6pGQAAAAASUVORK5CYII=",
        ),
        (value) => value.charCodeAt(0),
      );
      const modified = {
        status: "modified" as const,
        mime: "image/png" as const,
        cacheable: true,
        bytes,
        etag: '"same-cover"',
      };
      const first = await cache.read({ key, fetch: async () => modified });
      const image = document.createElement("img");
      image.src = first.file!.uri;
      document.body.append(image);
      await image.decode();
      const results: {
        source: string;
        cached: string;
        final: string;
        updated: boolean;
        decodable: boolean;
      }[] = [];
      try {
        for (const status of ["modified", "not-modified"] as const) {
          now += cache.limits.freshMs + 1;
          const cached: Awaited<ReturnType<typeof cache.read>>[] = [];
          const result = await cache.read(
            {
              key,
              fetch: async () =>
                status === "modified" ? modified : { status, cacheable: true },
            },
            { onCached: (value) => cached.push(value) },
          );
          results.push({
            source: result.source,
            cached: cached[0].file!.uri,
            final: result.file!.uri,
            updated: result.updatedAt === now,
            decodable: image.complete && image.naturalWidth === 1,
          });
          for (const value of cached) value.file?.release();
          result.file?.release();
        }
        const live = await (await fetch(first.file!.uri)).arrayBuffer();
        const original = first.file!.uri;
        first.file!.release();
        first.file!.release();
        const revoked = await fetch(original).then(
          () => false,
          () => true,
        );
        return {
          results,
          original,
          liveBytes: live.byteLength,
          expectedBytes: bytes.byteLength,
          revoked,
          files: (
            await (
              await caches.open("lumoralingo-client-media-files-v1")
            ).keys()
          ).length,
        };
      } finally {
        first.file?.release();
        cache.dispose();
        storage.close();
      }
    },
    `/@fs/${resolve("../../packages/shared/src/clientCache/media/mediaReadCache.ts").replace(/\\/g, "/")}`,
  );
  expect(observed.results).toEqual(
    ["network", "validated"].map((source) => ({
      source,
      cached: observed.original,
      final: observed.original,
      updated: true,
      decodable: true,
    })),
  );
  expect(observed.liveBytes).toBe(observed.expectedBytes);
  expect(observed.files).toBe(1);
  expect(observed.revoked).toBe(true);
});

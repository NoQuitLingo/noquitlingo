import { expect, test, type Page } from "@playwright/test";

test("an abandoned blocked upgrade cannot write a position after the blocker closes", async ({
  page,
}) => {
  await fixture(page);
  const result = await page.evaluate(async () => {
    const name = "podcast-position-blocked-fixture";
    const blocker = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () =>
        request.result.createObjectStore("positions", { keyPath: "episodeId" });
      request.onsuccess = () => resolve(request.result);
    });
    const blocked = new Promise<void>((resolve) => {
      blocker.onversionchange = () => resolve();
    });
    const path = "/src/utils/podcastPositionStorage.ts";
    const { createPodcastPositionStorage } = (await import(
      /* @vite-ignore */ path
    )) as typeof import("../src/utils/podcastPositionStorage");
    const store = createPodcastPositionStorage(name);
    const controller = new AbortController();
    const row = {
      episodeId: 7,
      position: 50,
      isFinished: false,
      timestamp: 100,
      deviceId: "fixture",
      deviceType: "desktop" as const,
      playbackRate: 1,
    };
    const pending = store.save("account-a", row, controller.signal).then(
      () => false,
      () => true,
    );
    await blocked;
    controller.abort();
    blocker.close();
    const rejected = await pending;
    const saved = await store.get("account-a", 7);
    await store.close();
    return { rejected, saved };
  });
  expect(result).toEqual({ rejected: true, saved: null });
});

async function fixture(page: Page) {
  await page.route("**/podcast-position-fixture", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><html><body>Position storage contract</body></html>",
    }),
  );
  await page.goto("/podcast-position-fixture");
}

test("scoped progress survives reopen without adopting or deleting legacy positions", async ({
  page,
}) => {
  await fixture(page);
  const result = await page.evaluate(async () => {
    const name = "podcast-position-upgrade-fixture";
    const old = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () =>
        request.result.createObjectStore("positions", { keyPath: "episodeId" });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const transaction = old.transaction("positions", "readwrite");
      transaction
        .objectStore("positions")
        .put({ episodeId: 7, position: 999, isFinished: true });
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
    old.close();
    const path = "/src/utils/podcastPositionStorage.ts";
    const { createPodcastPositionStorage } = (await import(
      /* @vite-ignore */ path
    )) as typeof import("../src/utils/podcastPositionStorage");
    const store = createPodcastPositionStorage(name);
    const a = JSON.stringify(["https://backend.test/a", "same-user"]);
    const b = JSON.stringify(["https://backend.test/b", "same-user"]);
    const before = await store.get(a, 7);
    const row = {
      episodeId: 7,
      position: 25,
      isFinished: true,
      timestamp: 100,
      deviceId: "fixture",
      deviceType: "desktop" as const,
      playbackRate: 1,
    };
    await store.save(a, row);
    await store.save(b, { ...row, position: 8, isFinished: false });
    await store.close();
    const restored = createPodcastPositionStorage(name);
    const rows = [await restored.get(a, 7), await restored.get(b, 7)];
    await restored.close();
    const legacy = await new Promise<unknown>((resolve, reject) => {
      const request = indexedDB.open(name, 2);
      request.onsuccess = () => {
        const db = request.result;
        const transaction = db.transaction("positions", "readonly");
        const read = transaction.objectStore("positions").get(7);
        transaction.oncomplete = () => {
          db.close();
          resolve(read.result);
        };
      };
      request.onerror = () => reject(request.error);
    });
    return { before, rows, legacy };
  });
  expect(result.before).toBeNull();
  expect(result.rows).toMatchObject([
    { position: 25, isFinished: true },
    { position: 8, isFinished: false },
  ]);
  expect(result.legacy).toMatchObject({ position: 999 });
});

test("an aborted position write is not acknowledged and preserves committed progress", async ({
  page,
}) => {
  await fixture(page);
  const result = await page.evaluate(async () => {
    const path = "/src/utils/podcastPositionStorage.ts";
    const { createPodcastPositionStorage } = (await import(
      /* @vite-ignore */ path
    )) as typeof import("../src/utils/podcastPositionStorage");
    const store = createPodcastPositionStorage(
      "podcast-position-abort-fixture",
    );
    const row = {
      episodeId: 7,
      position: 25,
      isFinished: false,
      timestamp: 100,
      deviceId: "fixture",
      deviceType: "desktop" as const,
      playbackRate: 1,
    };
    await store.save("account-a", row);
    const original = IDBObjectStore.prototype.put;
    let rejected = false;
    IDBObjectStore.prototype.put = function (...args) {
      const request = original.apply(this, args);
      if (this.name === "scoped_positions") this.transaction.abort();
      return request;
    };
    try {
      await store.save("account-a", { ...row, position: 80 });
    } catch {
      rejected = true;
    } finally {
      IDBObjectStore.prototype.put = original;
    }
    const saved = await store.get("account-a", 7);
    await store.close();
    return { rejected, saved };
  });
  expect(result.rejected).toBe(true);
  expect(result.saved?.position).toBe(25);
});

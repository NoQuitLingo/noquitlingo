import { expect, test, type Page } from "@playwright/test";
import type {
  CacheEntry,
  CacheInvalidation,
  ClientCacheStorage,
} from "@noquitlingo/shared/client-cache";

type StorageWindow = typeof window & {
  cacheTestStorage: ClientCacheStorage & { close(): void };
  cacheTestInvalidations: CacheInvalidation[];
};

test("IndexedDB usage selects exact account and domain sets, including empty selections", async ({
  page,
}) => {
  await initialize(page, "noquitlingo-cache-usage-domain-selection");
  const result = await page.evaluate(async () => {
    const path = "/src/lib/indexedDbClientCache.ts";
    const { createIndexedDbClientCache } = (await import(
      /* @vite-ignore */ path
    )) as typeof import("../src/lib/indexedDbClientCache");
    let storage = (window as StorageWindow).cacheTestStorage;
    const policy = {
      freshMs: 100,
      displayMs: 1000,
      retainMs: 10_000,
      maxEntries: 10,
      maxBytes: 1000,
      maxEntryBytes: 100,
    };
    const limits = {
      maxEntries: 20,
      maxBytes: 2000,
      domains: { navigation: policy, "ocr-result": policy },
    } as Parameters<ClientCacheStorage["commit"]>[2];
    const base: CacheEntry = {
      scope: "account-a",
      key: "home",
      domain: "navigation",
      representation: "v1",
      schema: 1,
      payload: '"中🙂"',
      bytes: new TextEncoder().encode('"中🙂"').byteLength,
      validatedAt: 100,
      accessedAt: 100,
      retainUntil: 10_000,
    };
    for (const row of [
      base,
      { ...base, key: "ocr", domain: "ocr-result" as const },
      { ...base, scope: "account-b" },
    ]) {
      if ((await storage.commit(row, 0, limits, 100)).status !== "stored")
        throw new Error("Fixture commit failed");
    }
    storage.close();
    storage = await createIndexedDbClientCache({
      databaseName: "noquitlingo-cache-usage-domain-selection",
    });
    (window as StorageWindow).cacheTestStorage = storage;
    const before = {
      all: await storage.usage(),
      account: await storage.usage("account-a"),
      domain: await storage.usage(undefined, ["navigation"]),
      combined: await storage.usage("account-a", ["navigation", "ocr-result"]),
      duplicate: await storage.usage("account-a", ["ocr-result", "ocr-result"]),
      missing: await storage.usage("account-a", ["dictionary"]),
      empty: await storage.usage(undefined, []),
      emptyAccount: await storage.usage("account-a", []),
      otherAccount: await storage.usage("account-a' OR 1=1 --"),
    };
    await storage.invalidate("account-a", ["ocr-result"]);
    return {
      bytes: base.bytes,
      before,
      remaining: await storage.usage(undefined, ["navigation"]),
      cleared: await storage.usage("account-a", ["ocr-result"]),
    };
  });
  const { bytes } = result;
  expect(result.before).toEqual({
    all: { entries: 3, bytes: 3 * bytes },
    account: { entries: 2, bytes: 2 * bytes },
    domain: { entries: 2, bytes: 2 * bytes },
    combined: { entries: 2, bytes: 2 * bytes },
    duplicate: { entries: 1, bytes },
    missing: { entries: 0, bytes: 0 },
    empty: { entries: 0, bytes: 0 },
    emptyAccount: { entries: 0, bytes: 0 },
    otherAccount: { entries: 0, bytes: 0 },
  });
  expect(result.remaining).toEqual({ entries: 2, bytes: 2 * bytes });
  expect(result.cleared).toEqual({ entries: 0, bytes: 0 });
});

test("IndexedDB domain fences preserve unrelated writers but reject selected-domain and full clears", async ({
  page,
}) => {
  await initialize(page, "noquitlingo-cache-domain-fences");
  const statuses = await page.evaluate(async () => {
    const path = "/src/lib/indexedDbClientCache.ts";
    const { createIndexedDbClientCache } = await import(
      /* @vite-ignore */ path
    );
    const peer = await createIndexedDbClientCache({
      databaseName: "noquitlingo-cache-domain-fences",
    });
    const storage = (window as StorageWindow).cacheTestStorage;
    const policy = {
      freshMs: 60_000,
      displayMs: 60_000,
      retainMs: 60_000,
      maxEntries: 10,
      maxBytes: 10_000,
      maxEntryBytes: 1000,
    };
    const limits = {
      maxEntries: 10,
      maxBytes: 10_000,
      domains: { "player-core": policy },
    } as Parameters<ClientCacheStorage["commit"]>[2];
    const row: CacheEntry = {
      scope: "account-a",
      key: JSON.stringify(["player-core", "core-v1", "book", null]),
      domain: "player-core",
      representation: "core-v1",
      schema: 1,
      payload: "{}",
      bytes: 2,
      validatedAt: 100,
      accessedAt: 100,
      retainUntil: 10000,
    };
    try {
      const before = await storage.read(row.scope, row.key, 100);
      await peer.invalidate(row.scope, ["statistics"]);
      const unrelated = await storage.commit(
        row,
        before.generation,
        limits,
        100,
      );
      await peer.invalidate(row.scope, ["player-core"]);
      const selected = await storage.commit(
        row,
        before.generation,
        limits,
        100,
      );
      const fresh = await storage.read(row.scope, row.key, 100);
      await peer.invalidate(row.scope);
      const full = await storage.commit(row, fresh.generation, limits, 100);
      return [unrelated.status, selected.status, full.status];
    } finally {
      peer.close();
    }
  });
  expect(statuses).toEqual(["stored", "obsolete", "obsolete"]);
});

async function initialize(page: Page, databaseName: string) {
  await page.route("**/client-cache-storage-fixture", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><html><body>Storage contract fixture</body></html>",
    }),
  );
  await page.goto("/client-cache-storage-fixture");
  await page.evaluate(async (name) => {
    const path = "/src/lib/indexedDbClientCache.ts";
    const { createIndexedDbClientCache } = (await import(
      /* @vite-ignore */ path
    )) as typeof import("../src/lib/indexedDbClientCache");
    const target = window as StorageWindow;
    target.cacheTestStorage = await createIndexedDbClientCache({
      databaseName: name,
    });
    target.cacheTestInvalidations = [];
    target.cacheTestStorage.subscribe?.((scope) =>
      target.cacheTestInvalidations.push(scope),
    );
  }, databaseName);
}

test("IndexedDB survives a page restart and prevents cross-tab cache resurrection", async ({
  page,
  context,
}) => {
  const name = "noquitlingo-client-cache-e2e-restart";
  await initialize(page, name);
  const entry: CacheEntry = {
    schema: 1,
    scope: "fixture-alice",
    key: "home",
    domain: "navigation",
    representation: "home-v1",
    payload: '{"title":"Alice"}',
    bytes: 17,
    validatedAt: 100,
    accessedAt: 100,
    retainUntil: 10_000,
    etag: '"v1"',
  };
  await page.evaluate(async (row) => {
    // Deliberately tiny fixture budgets exercise the production eviction path.
    const domains = Object.fromEntries(
      ["navigation", "statistics"].map((domain) => [
        domain,
        {
          freshMs: 60_000,
          displayMs: 86_400_000,
          retainMs: 604_800_000,
          maxEntries: 2,
          maxBytes: 1000,
          maxEntryBytes: 500,
        },
      ]),
    );
    await (window as StorageWindow).cacheTestStorage.commit(
      row,
      0,
      { maxEntries: 2, maxBytes: 1000, domains } as Parameters<
        ClientCacheStorage["commit"]
      >[2],
      100,
    );
    (window as StorageWindow).cacheTestStorage.close();
  }, entry);
  await initialize(page, name);
  const restored = await page.evaluate(() =>
    (window as StorageWindow).cacheTestStorage.read(
      "fixture-alice",
      "home",
      200,
    ),
  );
  expect(restored).toMatchObject({
    generation: 0,
    entry: { payload: entry.payload, etag: '"v1"' },
  });
  const other = await context.newPage();
  await initialize(other, name);
  await other.evaluate(() =>
    (window as StorageWindow).cacheTestStorage.invalidate("fixture-alice"),
  );
  await expect
    .poll(() =>
      page.evaluate(() => (window as StorageWindow).cacheTestInvalidations),
    )
    .toEqual([{ scope: "fixture-alice" }]);
  const late = await page.evaluate(async (row) => {
    const target = window as StorageWindow;
    // Generation rejection precedes all policy / payload work.
    return target.cacheTestStorage.commit(
      row,
      0,
      {} as Parameters<ClientCacheStorage["commit"]>[2],
      200,
    );
  }, entry);
  expect(late.status).toBe("obsolete");
  await other.evaluate(() =>
    (window as StorageWindow).cacheTestStorage.invalidate(
      "fixture-alice",
      ["navigation"],
      "forbidden",
    ),
  );
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as StorageWindow).cacheTestInvalidations.at(-1),
      ),
    )
    .toEqual({
      scope: "fixture-alice",
      domains: ["navigation"],
      reason: "forbidden",
    });
  expect(
    await page.evaluate(() =>
      (window as StorageWindow).cacheTestStorage.usage(),
    ),
  ).toEqual({ entries: 0, bytes: 0 });
});

test("IndexedDB enforces cross-account budgets without clearing unrelated origin data", async ({
  page,
}) => {
  await initialize(page, "noquitlingo-client-cache-e2e-budgets");
  const result = await page.evaluate(async () => {
    localStorage.setItem("retained-outbox-fixture", "pending mutation");
    const store = (window as StorageWindow).cacheTestStorage;
    const limits = {
      maxEntries: 2,
      maxBytes: 100,
      domains: {
        navigation: {
          freshMs: 100,
          displayMs: 1000,
          retainMs: 10_000,
          maxEntries: 2,
          maxBytes: 100,
          maxEntryBytes: 50,
        },
      },
    } as Parameters<ClientCacheStorage["commit"]>[2];
    for (let index = 0; index < 3; index++) {
      await store.commit(
        {
          schema: 1,
          scope: String(index),
          key: "home",
          domain: "navigation",
          representation: "v1",
          payload: "{}",
          bytes: 2,
          validatedAt: index,
          accessedAt: index,
          retainUntil: 10_000,
        },
        0,
        limits,
        100,
      );
    }
    const usage = await store.usage();
    const oldest = await store.read("0", "home", 100);
    await store.invalidate("1");
    return {
      usage,
      oldest,
      retained: localStorage.getItem("retained-outbox-fixture"),
      remaining: await store.usage(),
    };
  });
  expect(result).toEqual({
    usage: { entries: 2, bytes: 4 },
    oldest: { generation: 0, entry: null },
    retained: "pending mutation",
    remaining: { entries: 1, bytes: 2 },
  });
});

test("IndexedDB replaces the page tail atomically and keeps the revision fence after clearing", async ({
  page,
}) => {
  await initialize(page, "noquitlingo-client-cache-e2e-pages");
  const result = await page.evaluate(async () => {
    const storage = (window as StorageWindow).cacheTestStorage;
    const limits = {
      maxEntries: 10,
      maxBytes: 1000,
      domains: {
        navigation: {
          freshMs: 100,
          displayMs: 1000,
          retainMs: 10_000,
          maxEntries: 10,
          maxBytes: 1000,
          maxEntryBytes: 100,
        },
      },
    } as Parameters<ClientCacheStorage["commit"]>[2];
    const head: CacheEntry = {
      scope: "account-a",
      key: "head",
      domain: "navigation",
      representation: "pages-v1",
      schema: 1,
      payload: "{}",
      bytes: 2,
      validatedAt: 100,
      accessedAt: 100,
      retainUntil: 10_000,
      pageFamily: "head",
      pageIndex: 0,
    };
    const first = await storage.commit(head, 0, limits, 100);
    const tail = {
      ...head,
      key: "tail",
      pageIndex: 1,
      pageRevision: first.pageRevision,
    };
    await storage.commit(tail, 0, limits, 100);
    const unchanged = await storage.commit(head, 0, limits, 101);
    const before = await storage.usage();
    const updated = await storage.commit(
      { ...head, payload: "[]" },
      0,
      limits,
      102,
    );
    const removed = await storage.read("account-a", "tail", 102);
    const delayed = await storage.commit(tail, 0, limits, 102);
    const fourth = await storage.commit(
      { ...tail, pageIndex: 3, pageRevision: updated.pageRevision },
      0,
      limits,
      102,
    );
    await storage.invalidate("account-a");
    const recreated = await storage.commit(head, 1, limits, 103);
    const oldRevision = await storage.commit(tail, 1, limits, 103);
    const middle = { ...tail, pageRevision: recreated.pageRevision };
    const last = { ...middle, key: "last", pageIndex: 2 };
    await storage.commit(middle, 1, limits, 103);
    await storage.commit(last, 1, limits, 103);
    const changedMiddle = await storage.commit(
      { ...middle, payload: "[]" },
      1,
      limits,
      104,
    );
    const afterMiddle = await storage.usage();
    const lateMiddleTail = await storage.commit(last, 1, limits, 104);
    const newHead = await storage.commit(head, 1, limits, 105);
    return {
      first,
      unchanged,
      before,
      updated,
      removed,
      delayed,
      fourth,
      recreated,
      oldRevision,
      changedMiddle,
      afterMiddle,
      lateMiddleTail,
      newHead,
    };
  });
  expect(result.first).toMatchObject({ status: "stored", pageRevision: 1 });
  expect(result.unchanged).toMatchObject({ pageRevision: 1 });
  expect(result.before.entries).toBe(2);
  expect(result.updated).toMatchObject({
    status: "stored",
    pageRevision: 2,
    evicted: 1,
  });
  expect(result.removed.entry).toBeNull();
  expect(result.delayed.status).toBe("obsolete");
  expect(result.fourth.status).toBe("rejected");
  expect(result.recreated.pageRevision).toBe(3);
  expect(result.oldRevision.status).toBe("obsolete");
  expect(result.changedMiddle).toEqual({ status: "rejected", evicted: 3 });
  expect(result.afterMiddle.entries).toBe(0);
  expect(result.lateMiddleTail.status).toBe("obsolete");
  expect(result.newHead.pageRevision).toBe(4);
});

import { expect, it, vi } from "vitest";
import { createClientCacheRuntime } from "./clientCacheRuntime";
import { createMemoryCacheStorage } from "./memoryStorage";
import { readingCoreResource } from "./resources/readingCore";
import type { CacheDomain, CacheInvalidation, CacheResource } from "./types";
import type { MediaStorage } from "./media/types";
import { publishApiMutation } from "@noquitlingo/api";
import {
  bindClientCacheMutations,
  cacheDomainsForMutation,
} from "./mutationInvalidation";

function mediaStore(): MediaStorage {
  return {
    read: vi.fn(async () => ({ generation: 0, entry: null, file: null })),
    commit: vi.fn(async () => "stored" as const),
    revalidate: vi.fn(async () => "stored" as const),
    invalidate: vi.fn(async () => undefined),
    repair: vi.fn(async () => undefined),
    usage: vi.fn(async () => ({ entries: 0, bytes: 0 })),
  };
}

it.each([404, 410, 403, 401])(
  "isolates missing chapter images but still honors access denial (%s)",
  async (status) => {
    const runtime = createClientCacheRuntime(
      createMemoryCacheStorage(),
      mediaStore(),
      mediaStore(),
    );
    runtime.cache.setScope("alice");
    const owners = [runtime.media, runtime.pageImages!];
    for (const owner of owners) {
      owner.warm
        .remember("unrelated-artwork", "cover-447", {
          file: { uri: "file:///447.webp", bytes: 12, release: vi.fn() },
          updatedAt: Date.now(),
          source: "disk",
          refreshFailed: false,
        })
        .file!.release();
      expect(owner.warm.peek("unrelated-artwork")?.result.file?.uri).toBe(
        "file:///447.webp",
      );
    }
    try {
      await expect(
        runtime.cache.read(
          readingCoreResource(async () => new Response(null, { status }), {
            sourceId: "epub:deleted-book:13",
            locale: "en-US",
            includeSentences: false,
          }),
        ),
      ).rejects.toMatchObject({
        code:
          status === 401
            ? "unauthorized"
            : status === 403
              ? "forbidden"
              : "not-found",
      });
      for (const owner of owners) {
        if (status === 404 || status === 410)
          expect(owner.warm.peek("unrelated-artwork")?.result.file?.uri).toBe(
            "file:///447.webp",
          );
        else expect(owner.warm.peek("unrelated-artwork")).toBeUndefined();
      }
    } finally {
      runtime.dispose();
    }
  },
);

it("preserves both books and media when a route-only open completes in either account", async () => {
  const covers = mediaStore();
  const pages = mediaStore();
  const json = createMemoryCacheStorage();
  const runtime = createClientCacheRuntime(json, covers, pages);
  const domains: CacheDomain[] = [
    "navigation",
    "reading-core",
    "player-core",
    "visual-content",
    "ocr-result",
    "user-state-preview",
  ];
  const resources = domains.flatMap((domain) =>
    ["book-a", "book-b"].map((id) => ({
      domain,
      id,
      representation: "open-retention-v1",
      validate: (value: unknown): value is string => typeof value === "string",
      fetch: vi.fn(async () => ({ status: "modified" as const, data: id })),
    })),
  );
  const unbind = bindClientCacheMutations(runtime.cache);
  const invalidate = vi.spyOn(runtime.cache, "invalidateScope");
  try {
    for (const account of ["alice", "bob"]) {
      runtime.cache.setScope(account);
      for (const resource of resources) await runtime.cache.read(resource);
    }
    // Bob is active when Alice's earlier route request finishes.
    publishApiMutation("alice", "POST", "/api/shelf/items/1/open");
    publishApiMutation("bob", "POST", "/api/shelf/items/2/open");
    expect(invalidate).not.toHaveBeenCalled();
    for (const account of ["alice", "bob"]) {
      expect((await json.usage(account)).entries).toBe(12);
      runtime.cache.setScope(account);
      for (const resource of resources) await runtime.cache.read(resource);
    }
    for (const resource of resources)
      expect(resource.fetch).toHaveBeenCalledTimes(2);
    expect(covers.invalidate).not.toHaveBeenCalled();
    expect(pages.invalidate).not.toHaveBeenCalled();
  } finally {
    unbind();
    runtime.dispose();
  }
});

it("lets held cold content reads complete and persist once after a route-only open", async () => {
  const covers = mediaStore();
  const pages = mediaStore();
  const json = createMemoryCacheStorage();
  const commit = vi.spyOn(json, "commit");
  const invalidate = vi.spyOn(json, "invalidate");
  const runtime = createClientCacheRuntime(json, covers, pages);
  runtime.cache.setScope("alice");
  const unbind = bindClientCacheMutations(runtime.cache);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const resources = (["reading-core", "visual-content"] as const).map(
    (domain) => ({
      domain,
      id: "cold-book",
      representation: "open-retention-v1",
      validate: (value: unknown): value is string => typeof value === "string",
      fetch: vi.fn<CacheResource<string>["fetch"]>(async () => {
        await held;
        return { status: "modified", data: domain };
      }),
    }),
  );
  const completed = vi.fn();
  const reads = resources.map((resource) =>
    runtime.cache.read(resource).then((result) => {
      completed(resource.domain);
      return result;
    }),
  );
  // Observe rejection immediately too, so a regression that cancels a flight
  // remains an assertion failure rather than an unhandled promise rejection.
  const settled = Promise.allSettled(reads);
  try {
    await vi.waitFor(() => {
      for (const resource of resources)
        expect(resource.fetch).toHaveBeenCalledOnce();
    });
    expect((await json.usage("alice")).entries).toBe(0);
    publishApiMutation("alice", "POST", "/api/shelf/items/1/open");
    for (const resource of resources)
      expect(resource.fetch.mock.calls[0][0].signal.aborted).toBe(false);
    expect(completed).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
    expect(covers.invalidate).not.toHaveBeenCalled();
    expect(pages.invalidate).not.toHaveBeenCalled();
    release();
    await expect(Promise.all(reads)).resolves.toEqual(
      resources.map(({ domain }) =>
        expect.objectContaining({ data: domain, source: "network" }),
      ),
    );
    expect(completed).toHaveBeenCalledTimes(2);
    expect(commit).toHaveBeenCalledTimes(2);
    for (const resource of resources) {
      expect(completed).toHaveBeenCalledWith(resource.domain);
      await expect(runtime.cache.read(resource)).resolves.toMatchObject({
        data: resource.domain,
        source: "disk",
      });
      expect(resource.fetch).toHaveBeenCalledOnce();
    }
    expect(commit).toHaveBeenCalledTimes(2);
  } finally {
    release();
    await settled;
    unbind();
    runtime.dispose();
  }
});

it.each([
  "/api/content/index/refresh",
  "/api/shelf/items/175/prepare-mode",
  "/api/shelf/items/175/download",
])(
  "still clears content and media after a real library mutation: %s",
  async (path) => {
    const covers = mediaStore();
    const pages = mediaStore();
    const json = createMemoryCacheStorage();
    const runtime = createClientCacheRuntime(json, covers, pages);
    const unbind = bindClientCacheMutations(runtime.cache);
    try {
      runtime.cache.setScope("alice");
      await runtime.cache.read({
        domain: "reading-core",
        representation: "open-retention-v1",
        id: "book-a",
        validate: (value: unknown): value is string =>
          typeof value === "string",
        fetch: async () => ({ status: "modified", data: "old-content" }),
      });
      expect((await json.usage("alice")).entries).toBe(1);
      publishApiMutation("alice", "POST", path);
      await vi.waitFor(async () =>
        expect((await json.usage("alice")).entries).toBe(0),
      );
      expect(covers.invalidate).toHaveBeenCalledOnce();
      expect(pages.invalidate).toHaveBeenCalledOnce();
    } finally {
      unbind();
      runtime.dispose();
    }
  },
);

it.each(["scan", "jobs"])(
  "OCR %s invalidates results without withdrawing source images",
  async (operation) => {
    const covers = mediaStore();
    const pages = mediaStore();
    const json = createMemoryCacheStorage();
    const invalidate = vi.spyOn(json, "invalidate");
    const runtime = createClientCacheRuntime(json, covers, pages);
    runtime.cache.setScope("alice");
    await runtime.cache.invalidate(
      cacheDomainsForMutation({
        method: "POST",
        path: `/api/content/ocr/${operation}`,
      }),
    );
    expect(invalidate).toHaveBeenCalledWith("alice", ["ocr-result"], undefined);
    expect(pages.invalidate).not.toHaveBeenCalled();
    expect(covers.invalidate).not.toHaveBeenCalled();
    // Access denial is different from a normal OCR mutation.
    await runtime.cache.invalidateScope(
      "alice",
      ["ocr-result", "visual-content"],
      "forbidden",
    );
    expect(pages.invalidate).toHaveBeenCalledOnce();
    expect(covers.invalidate).toHaveBeenCalledOnce();
    runtime.dispose();
  },
);

it("includes the page-image owner in account retirement and failed cleanup, without clearing pages on progress", async () => {
  const covers = mediaStore();
  const pages = mediaStore();
  const json = createMemoryCacheStorage();
  const invalidateJson = vi.spyOn(json, "invalidate");
  const runtime = createClientCacheRuntime(json, covers, pages);
  runtime.cache.setScope("alice");
  expect(runtime.pageImages?.getScope()).toBe("alice");
  await runtime.cache.invalidate(["statistics", "user-state-preview"]);
  expect(pages.invalidate).not.toHaveBeenCalled();
  invalidateJson.mockClear();
  runtime.cache.setScope("bob");
  expect(runtime.pageImages?.getScope()).toBe("bob");
  vi.mocked(pages.invalidate).mockRejectedValueOnce(
    new Error("disk unavailable"),
  );
  expect(await runtime.cache.invalidateScope("alice")).toBe(false);
  expect(invalidateJson).not.toHaveBeenCalled();
  expect(covers.invalidate).toHaveBeenCalledWith("alice", undefined, undefined);
  expect(pages.invalidate).toHaveBeenCalledWith("alice", undefined, undefined);
  expect(await runtime.cache.invalidateScope("alice")).toBe(true);
  expect(invalidateJson).toHaveBeenCalledOnce();
  runtime.dispose();
  expect(runtime.pageImages?.getScope()).toBeNull();
});

it("shares account eligibility and clears inactive account files even without mounted images", async () => {
  const images = mediaStore();
  const runtime = createClientCacheRuntime(createMemoryCacheStorage(), images);
  runtime.cache.setScope("alice");
  expect(runtime.media.getScope()).toBe("alice");
  runtime.cache.setScope(null);
  expect(runtime.media.getScope()).toBeNull();
  runtime.cache.setScope("bob");
  expect(await runtime.cache.invalidateScope("alice")).toBe(true);
  expect(images.invalidate).toHaveBeenCalledWith("alice", undefined, undefined);
  expect(runtime.media.getScope()).toBe("bob");
  runtime.dispose();
});

it("keeps image caches when only learning progress/statistics change", async () => {
  const images = mediaStore();
  const runtime = createClientCacheRuntime(createMemoryCacheStorage(), images);
  runtime.cache.setScope("alice");
  await runtime.cache.invalidate([
    "statistics",
    "review-preview",
    "user-state-preview",
  ]);
  expect(images.invalidate).not.toHaveBeenCalled();
  runtime.dispose();
});

it("finishes media cleanup before JSON peers are notified, and never re-clears a peer event", async () => {
  const images = mediaStore();
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  vi.mocked(images.invalidate).mockReturnValue(pending);
  const storage = createMemoryCacheStorage();
  const invalidate = vi.fn(storage.invalidate);
  let peer!: (change: CacheInvalidation) => void;
  const runtime = createClientCacheRuntime(
    {
      ...storage,
      invalidate,
      subscribe: (listener) => {
        peer = listener;
        return () => undefined;
      },
    },
    images,
  );
  runtime.cache.setScope("alice");
  const clearing = runtime.cache.invalidate(["navigation"]);
  await vi.waitFor(() => expect(images.invalidate).toHaveBeenCalledOnce());
  expect(invalidate).not.toHaveBeenCalled();
  finish();
  expect(await clearing).toBe(true);
  expect(invalidate).toHaveBeenCalledOnce();
  const changes: string[] = [];
  runtime.media.subscribe((change) => changes.push(change.kind));
  peer({ scope: "alice", domains: ["navigation"], reason: "forbidden" });
  expect(changes[0]).toBe("denied");
  expect(images.invalidate).toHaveBeenCalledOnce();
  expect(invalidate).toHaveBeenCalledOnce();
  runtime.dispose();
});

it("does not claim that all read cache was cleared when file deletion failed", async () => {
  const images = mediaStore();
  vi.mocked(images.invalidate).mockRejectedValue(
    new Error("private path failure"),
  );
  const runtime = createClientCacheRuntime(createMemoryCacheStorage(), images);
  runtime.cache.setScope("alice");
  expect(await runtime.cache.invalidate()).toBe(false);
  runtime.dispose();
});

it.each(["apply", "pending/apply"])(
  "refreshes AI collection %s metadata without withdrawing books or raster stores",
  async (operation) => {
    const covers = mediaStore(),
      pages = mediaStore();
    const json = createMemoryCacheStorage();
    const runtime = createClientCacheRuntime(json, covers, pages);
    const stop = bindClientCacheMutations(runtime.cache);
    const changes = vi.fn();
    runtime.cache.subscribe(changes);
    try {
      runtime.cache.setScope("alice");
      for (const domain of [
        "navigation",
        "user-state-preview",
        "reading-core",
        "player-core",
        "visual-content",
        "ocr-result",
      ] as const)
        await runtime.cache.read({
          domain,
          id: "book-a",
          representation: "collection-v1",
          validate: (value): value is string => typeof value === "string",
          fetch: async () => ({ status: "modified", data: "saved" }),
        });
      publishApiMutation(
        "alice",
        "POST",
        `/api/content/library-collections/ai/${operation}`,
      );
      await vi.waitFor(async () =>
        expect(
          (await json.usage("alice", ["navigation", "user-state-preview"]))
            .entries,
        ).toBe(0),
      );
      expect(covers.invalidate).not.toHaveBeenCalled();
      expect(pages.invalidate).not.toHaveBeenCalled();
      expect((await json.usage("alice")).entries).toBe(4);
      expect(changes).toHaveBeenCalledWith({
        kind: "invalidate",
        scope: "alice",
        domains: ["navigation", "user-state-preview"],
        mode: "refresh",
      });
    } finally {
      stop();
      runtime.dispose();
    }
  },
);

it("changes JSON/media admission only on scope transitions, not ordinary refresh or hard clear", async () => {
  const runtime = createClientCacheRuntime(
    createMemoryCacheStorage(),
    mediaStore(),
    mediaStore(),
  );
  try {
    for (const owner of [runtime.cache, runtime.media, runtime.pageImages!]) {
      expect(owner.getAdmission()).toEqual({ scope: null, epoch: 0 });
    }
    runtime.cache.setScope("alice");
    const json = runtime.cache.getAdmission(),
      media = runtime.media.getAdmission();
    runtime.cache.setScope("alice");
    await runtime.cache.refresh(["navigation"]);
    await runtime.cache.invalidate(["navigation"]);
    expect(runtime.cache.getAdmission()).toBe(json);
    expect(runtime.media.getAdmission()).toBe(media);
    runtime.cache.setScope(null);
    runtime.cache.setScope("alice");
    expect(runtime.cache.getAdmission()).toEqual({
      scope: "alice",
      epoch: json.epoch + 2,
    });
    expect(runtime.media.getAdmission()).toEqual(runtime.cache.getAdmission());
    expect(runtime.pageImages!.getAdmission()).toEqual(
      runtime.cache.getAdmission(),
    );
  } finally {
    runtime.dispose();
  }
});

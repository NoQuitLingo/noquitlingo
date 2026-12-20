import { describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientReadCache";
import { createCacheKey } from "../identity";
import { createMemoryCacheStorage } from "../memoryStorage";
import { CLIENT_CACHE_LIMITS, getCacheDisplayMs } from "../policies";
import {
  cacheSafeResourceUrl,
  navigationContinueResource,
  navigationSummaryResource,
  projectNavigationContinue,
  projectNavigationSummary,
} from "./navigation";

const summary = () => ({
  schema_version: "1.0",
  collections: {
    reading: {
      count: 1,
      previews: [
        {
          id: "epub:book",
          source_type: "epub",
          item_id: "book",
          title: "Book",
        },
      ],
    },
    podcast: { count: 0, previews: [] },
    audiobook: { count: 0, previews: [] },
    "visual-reading": { count: 0, previews: [] },
  },
});
const continueItem = () => ({
  id: "epub:book:0",
  source_type: "epub",
  content_id: "book",
  mode: "sentence_study",
  title: "Book",
  path: "/sentence-study?book_id=book",
  progress_percent: 35,
  next_chapter_handoff: {
    kind: "completed_to_next",
    completed_source_id: "epub:book:0",
    completed_unit_index: 0,
    completed_subtitle: "Finished chapter",
  },
});
const json = (value: unknown) =>
  new Response(JSON.stringify(value), {
    headers: { ETag: '"revision-1"', "Content-Type": "application/json" },
  });

async function restartWithRetainedContinue(age: number) {
  const validatedAt = 1_000_000;
  let now = validatedAt;
  const scope = "test-account";
  const storage = createMemoryCacheStorage();
  const request = vi.fn(async () => json({ items: [continueItem()] }));
  const resource = navigationContinueResource(request, { locale: "en-US" });
  const key = createCacheKey(resource);
  const writer = new ClientReadCache(storage, { now: () => now });
  writer.setScope(scope);
  try {
    // Await actual persistence, not merely the successful network publication.
    await writer.prefetch(resource, { signal: new AbortController().signal });
    expect((await storage.read(scope, key, now)).entry).toMatchObject({
      domain: "user-state-preview",
      representation: "navigation-continue-v1",
      validatedAt,
    });
  } finally {
    writer.dispose();
  }
  now += age;
  request.mockClear().mockRejectedValue(new TypeError("offline"));
  const cache = new ClientReadCache(storage, { now: () => now });
  cache.setScope(scope);
  return { cache, storage, request, resource, key, scope, validatedAt, now };
}

describe("resource URL validation", () => {
  it.each([
    ["HTTPS://cdn.test/image?revision=1", "HTTPS://cdn.test/image?revision=1"],
    ["/api/image?revision=1", "/api/image?revision=1"],
    ["https:cover.png", "https:cover.png"],
    [" \thttps://cdn.test/image ", " \thttps://cdn.test/image "],
    ["//cdn.test/image", null],
    ["https://person:password@cdn.test/image", null],
    ["https://cdn.test/image?%74oken=secret", null],
    ["data:image/png;base64,example", null],
  ])("preserves the URL policy for %s", (input, expected) => {
    expect(cacheSafeResourceUrl(input)).toBe(expected);
  });

  it("preserves empty and non-string input behavior", () => {
    expect(cacheSafeResourceUrl(null)).toBeNull();
    expect(cacheSafeResourceUrl(undefined)).toBeNull();
    expect(cacheSafeResourceUrl("")).toBeNull();
    expect(() => cacheSafeResourceUrl({})).toThrow();
  });

  it("reuses only successful bounded strings and evicts old verdicts", () => {
    const OriginalURL = URL;
    let parses = 0;
    class CountingURL extends OriginalURL {
      constructor(input: string | URL, base?: string | URL) {
        super(input, base);
        parses++;
      }
    }
    vi.stubGlobal("URL", CountingURL);
    try {
      const good = "https://memo.test/cover?revision=1";
      expect(cacheSafeResourceUrl(good)).toBe(good);
      expect(cacheSafeResourceUrl(good)).toBe(good);
      expect(parses).toBe(1);
      const rejected = "https://memo.test/cover?signature=secret";
      expect(cacheSafeResourceUrl(rejected)).toBeNull();
      expect(cacheSafeResourceUrl(rejected)).toBeNull();
      expect(parses).toBe(3);
      const long = `https://memo.test/${"x".repeat(2048)}`;
      expect(cacheSafeResourceUrl(long)).toBe(long);
      expect(cacheSafeResourceUrl(long)).toBe(long);
      expect(parses).toBe(5);
      for (let index = 0; index < 512; index++)
        cacheSafeResourceUrl(`https://memo.test/cover/${index}`);
      const afterFill = parses;
      cacheSafeResourceUrl("https://memo.test/cover/511");
      expect(parses).toBe(afterFill);
      expect(cacheSafeResourceUrl(good)).toBe(good);
      expect(parses).toBe(afterFill + 1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not reuse a verdict across URL implementation changes", () => {
    const OriginalURL = URL;
    const good = "https://parser-change.test/cover";
    expect(cacheSafeResourceUrl(good)).toBe(good);
    class RejectingURL extends OriginalURL {
      constructor(input: string | URL, base?: string | URL) {
        super(input, base);
        this.username = "blocked";
      }
    }
    vi.stubGlobal("URL", RejectingURL);
    try {
      expect(cacheSafeResourceUrl(good)).toBeNull();
      vi.stubGlobal("URL", undefined);
      expect(cacheSafeResourceUrl(good)).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
    expect(cacheSafeResourceUrl(good)).toBe(good);
  });
});

describe("navigation read resources", () => {
  it("projects only display fields, keeps stable versioned thumbnail URLs, and strips signed URLs/error details", () => {
    const value = summary();
    Object.assign(value.collections.reading.previews[0], {
      thumbnail_url:
        "/api/content/asset?source_id=epub%3Abook&asset_path=thumbnail&revision=abc",
      cover_url: "https://cdn.test/cover?X-Amz-Signature=secret",
      problem_detail: "private/path/provider-error",
      access_token: "secret",
      canonical_id: "book-id",
      track_count: 5,
    });
    const projected = projectNavigationSummary(value);
    expect(projected.collections.reading.previews[0]).toMatchObject({
      cover_url: null,
      canonical_id: "book-id",
      track_count: 5,
    });
    expect(projected.collections.reading.previews[0].thumbnail_url).toContain(
      "revision=abc",
    );
    expect(JSON.stringify(projected)).not.toContain("secret");
    expect(JSON.stringify(projected)).not.toContain("provider-error");
    expect(
      navigationSummaryResource(vi.fn(), { locale: "en-US" }).validate(
        projected,
      ),
    ).toBe(true);
    expect(
      navigationSummaryResource(vi.fn(), { locale: "en-US" }).validate(value),
    ).toBe(false);
  });

  it("preserves mode, resume and completed-to-next handoff without storing arbitrary server fields", () => {
    const item = { ...continueItem(), debug: "private-data" };
    expect(projectNavigationContinue({ items: [item] })).toEqual({
      items: [continueItem()],
    });
    expect(() =>
      projectNavigationContinue({
        items: [{ ...item, path: "/reading?token=secret" }],
      }),
    ).toThrow();
    expect(() =>
      projectNavigationContinue({
        items: [{ ...item, path: "/\\external.test" }],
      }),
    ).toThrow();
    expect(() =>
      projectNavigationContinue({ items: [{ ...item, mode: "unknown" }] }),
    ).toThrow();
  });

  it("retains book dismissals even when the server has no visible cards", () => {
    const visibility = { revision: 3, hidden: { "epub:lake": "hide-1" } };
    expect(
      projectNavigationContinue({
        items: [],
        visibility: { ...visibility, debug: "private" },
      }),
    ).toEqual({ items: [], visibility });
    expect(() =>
      projectNavigationContinue({
        items: [],
        visibility: { revision: 4, hidden: { "epub:lake@u8:1": "hide-2" } },
      }),
    ).toThrow();
  });

  it("shares locale-independent core while isolating preview window, collection and device-local variants", () => {
    const request = vi.fn();
    const base = { locale: "en-US", previewLimit: 12 };
    const keys = [
      base,
      { ...base, locale: "zh-CN" },
      { ...base, previewLimit: 24 },
      { ...base, collection: "audiobook" as const },
    ].map((options) =>
      createCacheKey(navigationSummaryResource(request, options)),
    );
    expect(keys[1]).toBe(keys[0]);
    expect(new Set(keys).size).toBe(3);
    expect(
      createCacheKey(navigationContinueResource(request, { locale: "zh-CN" })),
    ).toBe(
      createCacheKey(navigationContinueResource(request, { locale: "en-US" })),
    );
    expect(
      createCacheKey(navigationContinueResource(request, { locale: "en-US" })),
    ).not.toBe(
      createCacheKey(
        navigationContinueResource(request, {
          locale: "en-US",
          includeDeviceLocal: true,
        }),
      ),
    );
  });

  it("restores old home data before conditional response and never extends age on a transient failure", async () => {
    let now = 1_000_000;
    const storage = createMemoryCacheStorage();
    const cache = new ClientReadCache(storage, { now: () => now });
    cache.setScope("test-account");
    const request = vi.fn().mockResolvedValueOnce(json(summary()));
    const resource = navigationSummaryResource(request, {
      locale: "en-US",
      previewLimit: 12,
    });
    await cache.read(resource);
    now += 61_000;
    let finish!: (response: Response) => void;
    request.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    const cached = vi.fn();
    const pending = cache.read(resource, { onCached: cached });
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    expect(cached).toHaveBeenCalledWith(
      expect.objectContaining({
        updatedAt: 1_000_000,
        source: "disk",
        data: summary(),
      }),
    );
    expect(request.mock.calls[1]?.[1].headers).toEqual({
      "If-None-Match": '"revision-1"',
    });
    finish(new Response(null, { status: 503 }));
    await expect(pending).resolves.toMatchObject({
      updatedAt: 1_000_000,
      refreshFailed: true,
    });
    cache.dispose();
  });

  it("extends only Continue display to its existing retention, without changing domain limits", () => {
    const resource = navigationContinueResource(vi.fn(), { locale: "en-US" });
    const policy = CLIENT_CACHE_LIMITS.domains[resource.domain];
    expect(getCacheDisplayMs(resource)).toBe(24 * 60 * 60_000);
    expect(policy).toMatchObject({
      freshMs: 5_000,
      displayMs: 15 * 60_000,
      retainMs: 24 * 60 * 60_000,
    });
    expect(
      getCacheDisplayMs({ ...resource, representation: "other-state-v1" }),
    ).toBe(policy.displayMs);
    expect(getCacheDisplayMs({ ...resource, domain: "review-preview" })).toBe(
      15 * 60_000,
    );
    expect(
      getCacheDisplayMs(resource, {
        ...CLIENT_CACHE_LIMITS,
        domains: {
          ...CLIENT_CACHE_LIMITS.domains,
          "user-state-preview": { ...policy, retainMs: 60_000 },
        },
      }),
    ).toBe(60_000);
  });

  it.each([16 * 60_000, 60 * 60_000, 8 * 60 * 60_000, 24 * 60 * 60_000 - 1])(
    "restores an existing Continue entry after a cold offline restart at age %s without renewing it",
    async (age) => {
      const f = await restartWithRetainedContinue(age);
      try {
        const onCached = vi.fn();
        const result = await f.cache.read(f.resource, { onCached });
        expect(result).toMatchObject({
          data: { items: [continueItem()] },
          source: "disk",
          updatedAt: f.validatedAt,
          stale: true,
          refreshFailed: true,
        });
        expect(onCached).toHaveBeenCalledWith(
          expect.objectContaining({
            data: result.data,
            updatedAt: f.validatedAt,
          }),
        );
        expect(f.request).toHaveBeenCalledOnce();
        expect(
          (await f.storage.read(f.scope, f.key, f.now)).entry,
        ).toMatchObject({
          validatedAt: f.validatedAt,
          retainUntil: f.validatedAt + 24 * 60 * 60_000,
        });
      } finally {
        f.cache.dispose();
      }
    },
  );

  it("allows cache-only Continue restoration past fifteen minutes without a network attempt", async () => {
    const f = await restartWithRetainedContinue(60 * 60_000);
    try {
      expect(await f.cache.read(f.resource, { cacheOnly: true })).toMatchObject(
        {
          data: { items: [continueItem()] },
          source: "disk",
          updatedAt: f.validatedAt,
          stale: true,
        },
      );
      expect(f.request).not.toHaveBeenCalled();
    } finally {
      f.cache.dispose();
    }
  });

  it("still rejects Continue at its retention boundary", async () => {
    const f = await restartWithRetainedContinue(24 * 60 * 60_000);
    try {
      const onCached = vi.fn();
      await expect(
        f.cache.read(f.resource, { cacheOnly: true, onCached }),
      ).rejects.toMatchObject({ code: "unavailable" });
      await expect(
        f.cache.read(f.resource, { onCached }),
      ).rejects.toMatchObject({ code: "unavailable" });
      expect(onCached).not.toHaveBeenCalled();
    } finally {
      f.cache.dispose();
    }
  });

  it.each([401, 403, 404, 410])(
    "withdraws an older Continue snapshot on confirmed HTTP %s",
    async (status) => {
      const f = await restartWithRetainedContinue(60 * 60_000);
      try {
        f.request.mockResolvedValue(new Response(null, { status }));
        await expect(f.cache.read(f.resource)).rejects.toMatchObject({
          code:
            status === 401
              ? "unauthorized"
              : status === 403
                ? "forbidden"
                : "not-found",
        });
        expect((await f.storage.read(f.scope, f.key, f.now)).entry).toBeNull();
        await expect(
          f.cache.read(f.resource, { cacheOnly: true }),
        ).rejects.toMatchObject({ code: "unavailable" });
      } finally {
        f.cache.dispose();
      }
    },
  );

  it("does not cross account/admission boundaries or revive a cleared Continue snapshot", async () => {
    const f = await restartWithRetainedContinue(60 * 60_000);
    try {
      f.cache.setScope("other-account");
      await expect(
        f.cache.read(f.resource, { cacheOnly: true }),
      ).rejects.toMatchObject({ code: "unavailable" });
      f.cache.setScope(null);
      await expect(
        f.cache.read(f.resource, { cacheOnly: true }),
      ).rejects.toMatchObject({ code: "obsolete" });
      f.cache.setScope(f.scope);
      await f.cache.invalidate(["user-state-preview"]);
      await expect(
        f.cache.read(f.resource, { cacheOnly: true }),
      ).rejects.toMatchObject({ code: "unavailable" });
      expect(f.request).not.toHaveBeenCalled();
    } finally {
      f.cache.dispose();
    }
  });

  it("uses a shorter freshness window for continue state than source metadata", async () => {
    let now = 1_000_000;
    const cache = new ClientReadCache(createMemoryCacheStorage(), {
      now: () => now,
    });
    cache.setScope("test-account");
    const request = vi
      .fn()
      .mockImplementation((path: string) =>
        Promise.resolve(
          json(
            path.includes("source-summary")
              ? summary()
              : { items: [continueItem()] },
          ),
        ),
      );
    const sources = navigationSummaryResource(request, { locale: "en-US" });
    const progress = navigationContinueResource(request, { locale: "en-US" });
    await Promise.all([cache.read(sources), cache.read(progress)]);
    now += 6_000;
    await Promise.all([cache.read(sources), cache.read(progress)]);
    expect(request).toHaveBeenCalledTimes(3);
    expect(request.mock.calls[2]?.[0]).toBe("/api/content/continue?limit=20");
    cache.dispose();
  });
});

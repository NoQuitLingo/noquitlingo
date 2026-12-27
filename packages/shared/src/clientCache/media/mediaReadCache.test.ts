import { afterEach, expect, it, vi } from "vitest";
import { CacheReadError } from "../errors";
import { CACHE_STORAGE_DEADLINE_MS } from "../storageDeadline";
import {
  MediaReadCache,
  type MediaResource,
  type MediaReadResult,
} from "./mediaReadCache";
import {
  fetchConditionalImage,
  type ConditionalImage,
} from "./conditionalImage";
import {
  MEDIA_CACHE_LIMITS,
  PAGE_IMAGE_CACHE_LIMITS,
  type MediaEntry,
  type MediaStorage,
  type MediaCacheLimits,
} from "./types";

afterEach(() => vi.useRealTimers());
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
const response = (etag = '"v1"'): ConditionalImage => ({
  status: "modified",
  bytes: png,
  mime: "image/png",
  cacheable: true,
  etag,
});
const resource = (
  fetch: MediaResource["fetch"] = async () => response(),
): MediaResource => ({ key: "a".repeat(64), fetch });
function harness(limits: MediaCacheLimits = MEDIA_CACHE_LIMITS) {
  let now = 1_000_000;
  let seq = 0;
  const entries = new Map<string, MediaEntry>();
  const generations = new Map<string, number>();
  const resourceGenerations = new Map<string, number>();
  const invalidationSequences = new Map<string, number>();
  const release = vi.fn();
  const id = (scope: string, key: string) => `${scope}:${key}`;
  const generation = (scope: string, key: string) =>
    Math.max(
      generations.get(scope) ?? 0,
      resourceGenerations.get(id(scope, key)) ?? 0,
    );
  const storage: MediaStorage = {
    read: vi.fn(async (scope, key) => {
      const entry = entries.get(id(scope, key)) ?? null;
      return {
        generation: generation(scope, key),
        entry,
        file: entry
          ? {
              uri: `blob:${entry.fileId}`,
              bytes: entry.bytes,
              release: () => release(entry.fileId),
            }
          : null,
      };
    }),
    commit: vi.fn(async (entry, _bytes, expected) => {
      if (expected !== generation(entry.scope, entry.key)) return "obsolete";
      entries.set(id(entry.scope, entry.key), {
        ...entry,
        fileId: `${(++seq).toString(16).padStart(32, "0")}.image`,
      });
      return "stored";
    }),
    revalidate: vi.fn(async (entry, expected) => {
      if (expected !== generation(entry.scope, entry.key)) return "obsolete";
      if (!entries.has(id(entry.scope, entry.key))) return "rejected";
      entries.set(id(entry.scope, entry.key), entry);
      return "stored";
    }),
    invalidate: vi.fn(async (scope, resourceKey) => {
      const next = (invalidationSequences.get(scope) ?? 0) + 1;
      invalidationSequences.set(scope, next);
      if (resourceKey === undefined) generations.set(scope, next);
      else resourceGenerations.set(id(scope, resourceKey), next);
      for (const [key, entry] of entries)
        if (
          entry.scope === scope &&
          (resourceKey === undefined || entry.key === resourceKey)
        )
          entries.delete(key);
    }),
    repair: async () => undefined,
    usage: async (scope) =>
      [...entries.values()]
        .filter((entry) => scope === undefined || scope === entry.scope)
        .reduce(
          (sum, entry) => ({
            bytes: sum.bytes + entry.bytes,
            entries: sum.entries + 1,
          }),
          { bytes: 0, entries: 0 },
        ),
  };
  const cache = new MediaReadCache(storage, () => now, limits);
  cache.setScope("alice");
  return {
    cache,
    storage,
    release,
    entries,
    advance: (ms: number) => {
      now += ms;
    },
    now: () => now,
  };
}

function deliveryHarness(h: ReturnType<typeof harness>) {
  const validator = "a".repeat(64);
  const server = {
    url: `/api/content/delivery/read/book-cover/42/cover-thumb?revision=r1&validator=${validator}`,
    authorization: "session",
    capability: null,
    expires_at: null,
  };
  const resolution = () =>
    new Response(
      JSON.stringify({
        version: 1,
        selection: {
          kind: "book-cover",
          item_id: 42,
          variant: "cover-thumb",
          revision: "r1",
        },
        validator,
        read: {
          url: "https://edge.test/v1/read",
          authorization: "capability",
          capability: "ephemeral",
          expires_at: Math.floor(Date.now() / 1000) + 60,
        },
        server,
      }),
      {
        headers: {
          "Content-Type": "application/vnd.noquitlingo.delivery+json",
          "Cache-Control": "private, no-store",
        },
      },
    );
  const bytes = new Uint8Array([82, 73, 70, 70, 4, 0, 0, 0, 87, 69, 66, 80]);
  const image = (status = 200) =>
    new Response(status === 304 ? null : bytes, {
      status,
      headers: {
        "Content-Type": "image/webp",
        ETag: `"${validator}"`,
        "Cache-Control": "private, no-store",
      },
    });
  const request = vi.fn(async () => resolution());
  const edgeRequest = vi.fn(async (_url: string, _init: RequestInit) =>
    image(),
  );
  const sessionRequest = vi.fn(async (_url: string, _init: RequestInit) =>
    image(),
  );
  const fetch = vi.fn<MediaResource["fetch"]>((context) =>
    fetchConditionalImage({
      ...context,
      request,
      delivery: {
        url: "https://backend.test/api/content/delivery/cover/42/cover-thumb?v=r1",
        backend: "https://backend.test",
        edgeRequest,
        sessionRequest,
      },
    }),
  );
  const media: MediaResource = {
    ...resource(fetch),
    createTransientFile: () => ({
      uri: "blob:transient",
      bytes: 12,
      release: vi.fn(),
    }),
  };
  const events: string[] = [];
  h.cache.subscribe((event) => events.push(event.kind));
  return {
    image,
    resolution,
    request,
    edgeRequest,
    sessionRequest,
    fetch,
    media,
    events,
    bytes,
  };
}

it.each(["missing", "reclaimed"])(
  "shares the one renewal budget across %s 304 repair and retires detached warm bytes",
  async (mode) => {
    const h = harness();
    if (mode === "reclaimed") {
      const cached = await h.cache.read(resource());
      h.cache.warm.remember("cover", resource().key, cached).file?.release();
    }
    const d = deliveryHarness(h);
    const expired = () =>
      new Response(
        JSON.stringify({
          version: 1,
          error: {
            code: "capability_expired",
            category: "renewal",
            recovery: "renew",
          },
        }),
        {
          status: 401,
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "private, no-store",
          },
        },
      );
    d.edgeRequest
      .mockResolvedValueOnce(expired())
      .mockImplementationOnce(async () => {
        h.entries.clear();
        return d.image(304);
      })
      .mockResolvedValueOnce(expired());
    d.sessionRequest.mockResolvedValueOnce(d.resolution());
    await expect(h.cache.read(d.media, { force: true })).rejects.toMatchObject({
      code: "delivery-terminal",
    });
    expect(d.fetch).toHaveBeenCalledTimes(2);
    expect(d.fetch.mock.calls[0][0].imageSession).toBe(
      d.fetch.mock.calls[1][0].imageSession,
    );
    expect(d.fetch.mock.calls[1][0].validators).toEqual({});
    expect(d.request).toHaveBeenCalledOnce();
    expect(d.sessionRequest).toHaveBeenCalledOnce();
    expect(d.edgeRequest).toHaveBeenCalledTimes(3);
    expect(d.events).toEqual(["delivery-terminal", "invalidate"]);
    expect(h.cache.warm.peek("cover")).toBeUndefined();
    await vi.waitFor(() => expect(h.entries.size).toBe(0));
    h.cache.dispose();
  },
);

it.each(["missing", "reclaimed"])(
  "keeps %s 304 repair on the pinned fallback without another edge request",
  async (mode) => {
    const h = harness();
    if (mode === "reclaimed") (await h.cache.read(resource())).file?.release();
    const d = deliveryHarness(h);
    d.edgeRequest.mockRejectedValue(new TypeError("Failed to fetch"));
    d.sessionRequest.mockImplementationOnce(async () => {
      h.entries.clear();
      return d.image(304);
    });
    const result = await h.cache.read(d.media, { force: true });
    expect(result).toMatchObject({
      file: { uri: "blob:transient" },
      source: "network",
      transient: true,
    });
    expect(d.fetch).toHaveBeenCalledTimes(2);
    expect(d.fetch.mock.calls[0][0].imageSession).toBe(
      d.fetch.mock.calls[1][0].imageSession,
    );
    expect(d.fetch.mock.calls[1][0].validators).toEqual({});
    expect(d.sessionRequest).toHaveBeenCalledTimes(2);
    expect(d.sessionRequest.mock.calls[0][0]).toBe(
      d.sessionRequest.mock.calls[1][0],
    );
    expect(d.edgeRequest).toHaveBeenCalledOnce();
    expect(d.request).toHaveBeenCalledOnce();
    expect(h.entries.size).toBe(0);
    expect(d.events).toEqual([]);
    result.file?.release();
    h.cache.dispose();
  },
);

it("keeps the original 15s media deadline across a 304 body repair", async () => {
  vi.useFakeTimers();
  const h = harness();
  const d = deliveryHarness(h);
  d.edgeRequest
    .mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 14_000));
      return d.image(304);
    })
    .mockImplementationOnce(async () => new Promise(() => undefined));
  const failed = expect(h.cache.read(d.media)).rejects.toMatchObject({
    code: "delivery-terminal",
  });
  await vi.advanceTimersByTimeAsync(14_000);
  expect(d.fetch).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1000);
  await failed;
  expect(d.edgeRequest.mock.calls[1][1].signal?.aborted).toBe(true);
  expect(d.sessionRequest).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  h.cache.dispose();
});

it("accepts a genuine managed 304 as a view-only lease and withdraws its durable entry", async () => {
  const h = harness();
  const d = deliveryHarness(h);
  const old = await h.cache.read(
    resource(async () => ({
      ...response(`"${"a".repeat(64)}"`),
      bytes: d.bytes,
      mime: "image/webp",
    })),
  );
  const uri = old.file!.uri;
  old.file!.release();
  d.edgeRequest.mockResolvedValueOnce(d.image(304));
  const result = await h.cache.read(d.media, { force: true });
  expect(result).toMatchObject({
    file: { uri },
    transient: true,
    source: "validated",
  });
  expect(d.fetch).toHaveBeenCalledOnce();
  expect(h.entries.size).toBe(0);
  result.file?.release();
  h.cache.dispose();
});

it.each(["descriptor", "image"])(
  "holds a managed network slot until stalled %s cancellation actually drains",
  async (phase) => {
    vi.useFakeTimers();
    const h = harness({ ...MEDIA_CACHE_LIMITS, maxRequests: 1 });
    const d = deliveryHarness(h);
    const cancelled = deferred<void>();
    const cancel = vi.fn(() => cancelled.promise);
    const body = new ReadableStream<Uint8Array>({ cancel });
    const stalled = new Response(body, {
      headers: {
        "Content-Type":
          phase === "descriptor"
            ? "application/vnd.noquitlingo.delivery+json"
            : "image/webp",
        "Cache-Control": "private, no-store",
        ETag: `"${"a".repeat(64)}"`,
      },
    });
    if (phase === "descriptor") d.request.mockResolvedValueOnce(stalled);
    else d.edgeRequest.mockResolvedValueOnce(stalled);
    const failed = expect(h.cache.read(d.media)).rejects.toMatchObject({
      code: "delivery-terminal",
    });
    await vi.advanceTimersByTimeAsync(15_000);
    await failed; // The caller deadline is not actual work completion.
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(true);
    const nextFetch = vi.fn(async () => response());
    const next = h.cache.read({ ...resource(nextFetch), key: "b".repeat(64) });
    await vi.advanceTimersByTimeAsync(0);
    expect(nextFetch).not.toHaveBeenCalled();
    cancelled.resolve();
    await vi.advanceTimersByTimeAsync(0);
    (await next).file?.release();
    expect(body.locked).toBe(false);
    expect(nextFetch).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    h.cache.dispose();
  },
);

it("retires a managed UI consumer promptly while retaining cancelled-body admission until drain", async () => {
  vi.useFakeTimers();
  const h = harness({ ...MEDIA_CACHE_LIMITS, maxRequests: 1 });
  const d = deliveryHarness(h);
  const cancelled = deferred<void>();
  const body = new ReadableStream<Uint8Array>({
    cancel: () => cancelled.promise,
  });
  d.edgeRequest.mockResolvedValueOnce(
    new Response(body, {
      headers: {
        "Content-Type": "image/webp",
        "Cache-Control": "private, no-store",
        ETag: `"${"a".repeat(64)}"`,
      },
    }),
  );
  const controller = new AbortController();
  const failed = expect(
    h.cache.read(d.media, { signal: controller.signal }),
  ).rejects.toMatchObject({ code: "obsolete" });
  await vi.advanceTimersByTimeAsync(0);
  controller.abort();
  await failed;
  const nextFetch = vi.fn(async () => response());
  const next = h.cache.read({ ...resource(nextFetch), key: "b".repeat(64) });
  await vi.advanceTimersByTimeAsync(0);
  expect(nextFetch).not.toHaveBeenCalled();
  expect(body.locked).toBe(true);
  cancelled.resolve();
  await vi.advanceTimersByTimeAsync(0);
  (await next).file?.release();
  expect(body.locked).toBe(false);
  expect(d.events).toEqual([]);
  h.cache.dispose();
});

it("still releases an ordinary uncooperative adapter at its caller deadline", async () => {
  vi.useFakeTimers();
  const h = harness({ ...MEDIA_CACHE_LIMITS, maxRequests: 1 });
  const failed = expect(
    h.cache.read(resource(async () => new Promise(() => undefined))),
  ).rejects.toMatchObject({ code: "unavailable" });
  await vi.advanceTimersByTimeAsync(15_000);
  await failed;
  const fetch = vi.fn(async () => response());
  (
    await h.cache.read({ ...resource(fetch), key: "b".repeat(64) })
  ).file?.release();
  expect(fetch).toHaveBeenCalledOnce();
  h.cache.dispose();
});

it("does not reuse different-validator local bytes for a managed 304", async () => {
  const h = harness();
  (await h.cache.read(resource())).file?.release();
  const d = deliveryHarness(h);
  d.edgeRequest.mockResolvedValueOnce(d.image(304));
  const result = await h.cache.read(d.media, { force: true });
  expect(d.fetch).toHaveBeenCalledTimes(2);
  expect(d.fetch.mock.calls[1][0].validators).toEqual({});
  expect(result.file?.uri).toBe("blob:transient");
  result.file?.release();
  h.cache.dispose();
});

it("fails closed on unavailable transient capacity and permits a later explicit retry", async () => {
  const h = harness();
  (await h.cache.read(resource())).file?.release();
  const d = deliveryHarness(h);
  d.media.createTransientFile = () => null;
  await expect(h.cache.read(d.media, { force: true })).rejects.toMatchObject({
    code: "delivery-terminal",
  });
  expect(d.events).toEqual(["delivery-terminal", "invalidate"]);
  d.media.createTransientFile = () => ({
    uri: "blob:retry",
    bytes: 12,
    release: vi.fn(),
  });
  const result = await h.cache.read(d.media, { force: true });
  expect(result.file?.uri).toBe("blob:retry");
  expect(d.fetch.mock.calls[0][0].imageSession).not.toBe(
    d.fetch.mock.calls[1][0].imageSession,
  );
  result.file?.release();
  h.cache.dispose();
});

it("keeps an admitted managed cover visible when background validation returns 503", async () => {
  const h = harness();
  const d = deliveryHarness(h);
  const initial = d.image();
  initial.headers.set("Cache-Control", "private, max-age=0");
  initial.headers.set("X-NoQuitLingo-Local-Retention", "v1");
  initial.headers.set("X-NoQuitLingo-Content-Key", "book-cover/42/cover-thumb");
  initial.headers.set("X-NoQuitLingo-Content-Revision", "r1");
  d.request.mockResolvedValueOnce(initial);
  const displayed = await h.cache.read(d.media);
  let refreshed: MediaReadResult | undefined;
  try {
    expect(displayed.file).not.toBeNull();
    d.request.mockResolvedValueOnce(new Response(null, { status: 503 }));
    refreshed = await h.cache.read(d.media, { force: true });
    expect(refreshed).toMatchObject({
      file: { uri: displayed.file!.uri },
      refreshFailed: true,
    });
    expect(d.events).not.toContain("delivery-terminal");
    expect(h.entries.size).toBe(1);
  } finally {
    displayed.file?.release();
    refreshed?.file?.release();
    h.cache.dispose();
  }
});

it("does not convert an unknown post-transport managed exception into stale outage display", async () => {
  const h = harness();
  (await h.cache.read(resource())).file?.release();
  const d = deliveryHarness(h);
  await expect(
    h.cache.read(
      {
        ...d.media,
        fetch: async (context) => {
          await d.fetch(context);
          throw new Error("unknown adapter failure");
        },
      },
      { force: true },
    ),
  ).rejects.toMatchObject({ code: "delivery-terminal" });
  expect(d.events).toEqual(["delivery-terminal", "invalidate"]);
  h.cache.dispose();
});

it("drains a later unrelated image invalidation before reading and replacing a durable image", async () => {
  const h = harness();
  const key = "c".repeat(64);
  (
    await h.cache.read({ key, fetch: async () => response('"first"') })
  ).file?.release();
  h.advance(MEDIA_CACHE_LIMITS.freshMs + 1);
  vi.mocked(h.storage.read).mockClear();
  const invalidate = h.storage.invalidate;
  const firstDisk = deferred<void>(),
    secondDisk = deferred<void>();
  const secondStarted = deferred<void>();
  h.storage.invalidate = vi
    .fn()
    .mockImplementationOnce(
      async (...args: Parameters<MediaStorage["invalidate"]>) => {
        await firstDisk.promise;
        await invalidate(...args);
      },
    )
    .mockImplementationOnce(
      async (...args: Parameters<MediaStorage["invalidate"]>) => {
        secondStarted.resolve();
        await secondDisk.promise;
        await invalidate(...args);
      },
    );
  const first = h.cache.invalidateScope("alice", undefined, "a".repeat(64));
  const fetch = vi.fn(async () => response('"second"'));
  const cached: MediaReadResult[] = [];
  const reading = h.cache.read(
    { key, fetch },
    { onCached: (value) => cached.push(value) },
  );
  // Let the read capture the first tail before appending another key's clear.
  await Promise.resolve();
  const second = h.cache.invalidateScope("alice", undefined, "b".repeat(64));
  try {
    firstDisk.resolve();
    await first;
    await secondStarted.promise;
    for (let i = 0; i < 12; i++) await Promise.resolve();
    expect(h.storage.read).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    secondDisk.resolve();
    expect(await second).toBe(true);
    const result = await reading;
    expect(cached).toHaveLength(1);
    expect(cached[0].source).toBe("disk");
    expect(result.file?.uri).toMatch(/^blob:/);
    expect(h.entries.get(`alice:${key}`)?.etag).toBe('"second"');
    expect(fetch).toHaveBeenCalledOnce();
    for (const value of cached) value.file?.release();
    result.file?.release();
  } finally {
    firstDisk.resolve();
    secondDisk.resolve();
    await Promise.all([first, second]);
    (await reading).file?.release();
    h.cache.dispose();
  }
});

it("keeps failed later image clearing quarantined until an explicit successful recovery", async () => {
  const h = harness();
  const key = "c".repeat(64);
  (
    await h.cache.read({ key, fetch: async () => response('"first"') })
  ).file?.release();
  vi.mocked(h.storage.read).mockClear();
  vi.mocked(h.storage.commit).mockClear();
  const invalidate = h.storage.invalidate;
  const firstDisk = deferred<void>(),
    secondDisk = deferred<void>();
  h.storage.invalidate = vi
    .fn()
    .mockImplementationOnce(
      async (...args: Parameters<MediaStorage["invalidate"]>) => {
        await firstDisk.promise;
        await invalidate(...args);
      },
    )
    .mockImplementationOnce(async () => {
      await secondDisk.promise;
      throw new Error("clear unavailable");
    })
    .mockImplementation(invalidate);
  const first = h.cache.invalidateScope("alice", undefined, "a".repeat(64));
  const fetch = vi.fn(async () => response('"second"'));
  const reading = h.cache.read({ key, fetch });
  await Promise.resolve();
  const second = h.cache.invalidateScope("alice", undefined, "b".repeat(64));
  firstDisk.resolve();
  await first;
  secondDisk.resolve();
  expect(await second).toBe(false);
  expect(await reading).toMatchObject({ source: "network", file: null });
  expect(await h.cache.read({ key, fetch })).toMatchObject({
    source: "network",
    file: null,
  });
  expect(h.storage.read).not.toHaveBeenCalled();
  expect(h.storage.commit).not.toHaveBeenCalled();
  expect(h.entries.get(`alice:${key}`)?.etag).toBe('"first"');
  expect(
    await h.cache.invalidateScope("alice", undefined, "b".repeat(64)),
  ).toBe(true);
  expect(h.storage.invalidate).toHaveBeenLastCalledWith(
    "alice",
    undefined,
    undefined,
  );
  const recovered = await h.cache.read({ key, fetch });
  expect(recovered.file).not.toBeNull();
  expect(h.entries.get(`alice:${key}`)?.etag).toBe('"second"');
  recovered.file?.release();
  h.cache.dispose();
});

it.each(["abort", "ABA"])(
  "retires an image waiting for later clears on %s without disk or network work",
  async (reason) => {
    vi.useFakeTimers();
    const h = harness();
    const firstDisk = deferred<void>(),
      secondDisk = deferred<void>();
    const invalidate = h.storage.invalidate;
    h.storage.invalidate = vi
      .fn()
      .mockImplementationOnce(
        async (...args: Parameters<MediaStorage["invalidate"]>) => {
          await firstDisk.promise;
          await invalidate(...args);
        },
      )
      .mockImplementationOnce(
        async (...args: Parameters<MediaStorage["invalidate"]>) => {
          await secondDisk.promise;
          await invalidate(...args);
        },
      );
    const first = h.cache.invalidateScope("alice", undefined, "a".repeat(64));
    const fetch = vi.fn(async () => response());
    const controller = new AbortController();
    const reading = h.cache.read(
      { key: "c".repeat(64), fetch },
      { signal: controller.signal },
    );
    const retired = expect(reading).rejects.toMatchObject({ code: "obsolete" });
    await Promise.resolve();
    const second = h.cache.invalidateScope("alice", undefined, "b".repeat(64));
    firstDisk.resolve();
    await first;
    if (reason === "abort") controller.abort();
    else {
      h.cache.setScope("bob");
      h.cache.setScope("alice");
    }
    await retired;
    secondDisk.resolve();
    await second;
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(h.storage.read).not.toHaveBeenCalled();
    expect(h.storage.commit).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    h.cache.dispose();
  },
);

it("bounds the whole image invalidation queue wait to one storage deadline", async () => {
  vi.useFakeTimers();
  const h = harness();
  const firstDisk = deferred<void>(),
    secondDisk = deferred<void>();
  const invalidate = h.storage.invalidate;
  h.storage.invalidate = vi
    .fn()
    .mockImplementationOnce(
      async (...args: Parameters<MediaStorage["invalidate"]>) => {
        await firstDisk.promise;
        await invalidate(...args);
      },
    )
    .mockImplementationOnce(
      async (...args: Parameters<MediaStorage["invalidate"]>) => {
        await secondDisk.promise;
        await invalidate(...args);
      },
    );
  const first = h.cache.invalidateScope("alice", undefined, "a".repeat(64));
  const fetch = vi.fn(async () => response());
  const reading = h.cache.read({ key: "c".repeat(64), fetch });
  await vi.advanceTimersByTimeAsync(0);
  const second = h.cache.invalidateScope("alice", undefined, "b".repeat(64));
  await vi.advanceTimersByTimeAsync(CACHE_STORAGE_DEADLINE_MS - 500);
  firstDisk.resolve();
  await first;
  await vi.advanceTimersByTimeAsync(499);
  expect(fetch).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(await reading).toMatchObject({ source: "network", file: null });
  expect(fetch).toHaveBeenCalledOnce();
  expect(h.storage.read).not.toHaveBeenCalled();
  expect(h.storage.commit).not.toHaveBeenCalled();
  secondDisk.resolve();
  expect(await second).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(0);
  h.cache.dispose();
});

it("limits full-page downloads to two and cancels queued work on account retirement", async () => {
  const h = harness(PAGE_IMAGE_CACHE_LIMITS);
  const pending = deferred<ConditionalImage>();
  const fetch = vi.fn(async () => pending.promise);
  const results = Array.from({ length: 4 }, (_, index) =>
    h.cache
      .read({ key: String(index + 1).repeat(64), fetch })
      .catch((error) => error),
  );
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  h.cache.setScope("bob");
  pending.resolve(response());
  expect(
    (await Promise.all(results)).every((error) => error.code === "obsolete"),
  ).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(h.entries.size).toBe(0);
  h.cache.dispose();
});

it("evicts an exact-page version conflict and notifies visible consumers before cancellation", async () => {
  const h = harness(PAGE_IMAGE_CACHE_LIMITS);
  (await h.cache.read(resource())).file?.release();
  h.advance(PAGE_IMAGE_CACHE_LIMITS.freshMs + 1);
  const changes: string[] = [];
  h.cache.subscribe((change) => changes.push(change.kind));
  await expect(
    h.cache.read(
      resource(async () => {
        throw new CacheReadError("revision-changed");
      }),
    ),
  ).rejects.toMatchObject({ code: "revision-changed" });
  await vi.waitFor(() => expect(h.entries.size).toBe(0));
  expect(changes[0]).toBe("revision-changed");
  expect(changes[1]).toBe("invalidate");
  expect(h.storage.invalidate).toHaveBeenCalledWith(
    "alice",
    resource().key,
    "revision-changed",
  );
  h.cache.dispose();
});

it("preserves a peer's exact-version withdrawal without rebroadcast or a generic refresh", () => {
  const h = harness(PAGE_IMAGE_CACHE_LIMITS);
  const changes: string[] = [];
  h.cache.subscribe((change) => changes.push(change.kind));
  h.cache.acceptInvalidation("alice", "revision-changed", resource().key);
  expect(changes).toEqual(["revision-changed", "invalidate"]);
  expect(h.storage.invalidate).not.toHaveBeenCalled();
  h.cache.dispose();
});

it("restores a fresh image after a new owner starts, with a separately released URI lease", async () => {
  const h = harness();
  const first = await h.cache.read(resource());
  expect(first.file?.uri).toMatch(/^blob:/);
  expect(h.release).not.toHaveBeenCalled();
  first.file?.release();
  first.file?.release();
  expect(h.release).toHaveBeenCalledOnce();
  h.cache.dispose();
  const reopened = new MediaReadCache(h.storage, h.now);
  reopened.setScope("alice");
  const fetch = vi.fn(async () => response());
  const restored = await reopened.read(resource(fetch));
  expect(restored.source).toBe("disk");
  expect(fetch).not.toHaveBeenCalled();
  restored.file?.release();
  reopened.dispose();
  expect(h.release).toHaveBeenCalledTimes(2);
});

it("publishes an old local URI before one coalesced refresh and keeps visible leases alive", async () => {
  const h = harness();
  (await h.cache.read(resource())).file?.release();
  h.release.mockClear();
  h.advance(MEDIA_CACHE_LIMITS.freshMs + 1);
  const pending = deferred<ConditionalImage>();
  const seen = deferred<void>();
  const fetch = vi.fn(() => pending.promise);
  const old: MediaReadResult[] = [];
  const first = h.cache.read(resource(fetch), {
    onCached: (result) => {
      old.push(result);
      seen.resolve();
    },
  });
  await seen.promise;
  const second = h.cache.read(resource(fetch), {
    onCached: (result) => old.push(result),
  });
  expect(old).toHaveLength(2);
  pending.resolve(response('"v2"'));
  const fresh = await Promise.all([first, second]);
  expect(fetch).toHaveBeenCalledOnce();
  expect(fresh[0].file?.uri).not.toBe(old[0].file?.uri);
  expect(h.release).not.toHaveBeenCalled();
  old[0].file?.release();
  expect(h.release).not.toHaveBeenCalled();
  old[1].file?.release();
  expect(h.release).toHaveBeenCalledOnce();
  fresh[0].file?.release();
  fresh[1].file?.release();
  expect(h.release).toHaveBeenCalledTimes(2);
  h.cache.dispose();
});

it("retains transient-error images without extending the seven-day display deadline", async () => {
  const h = harness();
  (await h.cache.read(resource())).file?.release();
  h.advance(MEDIA_CACHE_LIMITS.freshMs + 1);
  const offline = resource(async () => {
    throw new CacheReadError("unavailable");
  });
  const fallback = await h.cache.read(offline);
  expect(fallback.refreshFailed).toBe(true);
  expect(fallback.updatedAt).toBe(1_000_000);
  fallback.file?.release();
  h.advance(MEDIA_CACHE_LIMITS.displayMs);
  const onCached = vi.fn();
  await expect(h.cache.read(offline, { onCached })).rejects.toMatchObject({
    code: "unavailable",
  });
  expect(onCached).not.toHaveBeenCalled();
  h.cache.dispose();
});

it("emits confirmed denial before cancelling and removes stored images without retry", async () => {
  const h = harness();
  (await h.cache.read(resource())).file?.release();
  h.advance(MEDIA_CACHE_LIMITS.freshMs + 1);
  const events: string[] = [];
  h.cache.subscribe((event) => events.push(event.kind));
  const fetch = vi.fn(async () => {
    throw new CacheReadError("forbidden");
  });
  let shown: MediaReadResult | undefined;
  await expect(
    h.cache.read(resource(fetch), {
      onCached: (result) => {
        shown = result;
      },
    }),
  ).rejects.toMatchObject({ code: "forbidden" });
  expect(events).toEqual(["denied", "invalidate"]);
  await vi.waitFor(() => expect(h.entries.size).toBe(0));
  expect(fetch).toHaveBeenCalledOnce();
  shown?.file?.release();
  h.cache.dispose();
});

it("rejects a former account's suspended network result and never commits its bytes", async () => {
  const h = harness();
  const pending = deferred<ConditionalImage>();
  const fetch = vi.fn(() => pending.promise);
  const read = h.cache.read(resource(fetch));
  const failed = expect(read).rejects.toMatchObject({ code: "obsolete" });
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  h.cache.setScope("bob");
  pending.resolve(response());
  await failed;
  expect(h.storage.commit).not.toHaveBeenCalled();
  h.cache.dispose();
});

it("only removes the denied image and preserves other covers in the same account", async () => {
  const h = harness();
  (await h.cache.read(resource())).file?.release();
  const other = { ...resource(), key: "b".repeat(64) };
  (await h.cache.read(other)).file?.release();
  const changes: Array<{ key?: string }> = [];
  h.cache.subscribe((change) => changes.push(change));
  await expect(
    h.cache.read(
      resource(async () => {
        throw new CacheReadError("not-found");
      }),
      { force: true },
    ),
  ).rejects.toMatchObject({ code: "not-found" });
  await vi.waitFor(() => expect(h.entries.size).toBe(1));
  expect(changes.every((event) => event.key === "a".repeat(64))).toBe(true);
  const retained = await h.cache.read(other);
  expect(retained.source).toBe("disk");
  retained.file?.release();
  h.cache.dispose();
});

it("retries a missing entity's 304 once without validators", async () => {
  const h = harness();
  const fetch = vi
    .fn()
    .mockResolvedValueOnce({ status: "not-modified", cacheable: true })
    .mockResolvedValueOnce(response());
  const result = await h.cache.read(resource(fetch));
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1][0].validators).toEqual({});
  result.file?.release();
  h.cache.dispose();
});

it("clears an older cache when the successful response becomes no-store", async () => {
  const h = harness();
  (await h.cache.read(resource())).file?.release();
  const result = await h.cache.read(
    resource(async () => ({ ...response(), cacheable: false })),
    { force: true },
  );
  expect(result.file).toBeNull();
  expect(h.entries.size).toBe(0);
  h.cache.dispose();
});

it("re-fetches once if the OS reclaims an image while its conditional request is pending", async () => {
  const h = harness();
  (await h.cache.read(resource())).file?.release();
  const fetch = vi
    .fn()
    .mockImplementationOnce(async () => {
      h.entries.clear();
      return { status: "not-modified", cacheable: true };
    })
    .mockResolvedValueOnce(response('"restored"'));
  const restored = await h.cache.read(resource(fetch), { force: true });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1][0].validators).toEqual({});
  expect(restored.file).not.toBeNull();
  expect(restored.source).toBe("network");
  restored.file?.release();
  h.cache.dispose();
});

it("bounds a hung read, releases its late Blob URI, and uses live-image fallback", async () => {
  vi.useFakeTimers();
  const h = harness();
  const pending = deferred<Awaited<ReturnType<MediaStorage["read"]>>>();
  vi.mocked(h.storage.read).mockReturnValue(pending.promise);
  const result = h.cache.read(resource());
  await vi.advanceTimersByTimeAsync(2_000);
  expect((await result).file).toBeNull();
  pending.resolve({
    entry: null,
    generation: 0,
    file: { uri: "blob:late", bytes: 12, release: h.release },
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(h.release).toHaveBeenCalledOnce();
  h.cache.dispose();
});

it("quarantines a hung write until clear and never blocks live image display", async () => {
  vi.useFakeTimers();
  const h = harness();
  vi.mocked(h.storage.commit).mockReturnValue(new Promise(() => undefined));
  const pending = h.cache.read(resource());
  await vi.advanceTimersByTimeAsync(2_000);
  expect((await pending).file).toBeNull();
  await expect(h.cache.read(resource())).resolves.toMatchObject({
    source: "network",
    file: null,
  });
  expect(h.storage.commit).toHaveBeenCalledOnce();
  h.cache.dispose();
});

it("keeps a settled commit usable after its follow-up read times out and releases the late URI", async () => {
  vi.useFakeTimers();
  const h = harness();
  const read = h.storage.read;
  const followUp = deferred<Awaited<ReturnType<MediaStorage["read"]>>>();
  h.storage.read = vi
    .fn()
    .mockImplementationOnce(read)
    .mockReturnValueOnce(followUp.promise)
    .mockImplementation(read);
  const pending = h.cache.read(resource());
  await vi.advanceTimersByTimeAsync(2_000);
  expect((await pending).file).toBeNull();
  expect(h.entries.size).toBe(1);
  const fetch = vi.fn(async () => response());
  const restored = await h.cache.read(resource(fetch));
  expect(restored.source).toBe("disk");
  expect(restored.file).not.toBeNull();
  expect(fetch).not.toHaveBeenCalled();
  restored.file?.release();
  followUp.resolve(await read("alice", resource().key, h.now()));
  await vi.advanceTimersByTimeAsync(0);
  expect(h.release).toHaveBeenCalledTimes(2);
  h.cache.dispose();
  expect(vi.getTimerCount()).toBe(0);
});
it("accepts key-specific peer denial without echoing or deleting unrelated local images", async () => {
  const { storage } = harness();
  let notify!: (change: import("./types").MediaInvalidation) => void;
  const stop = vi.fn();
  const cache = new MediaReadCache({
    ...storage,
    subscribe: (listener) => {
      notify = listener;
      return stop;
    },
  });
  cache.setScope("alice");
  const a = resource();
  const b = {
    ...resource(),
    key: "b".repeat(64),
    fetch: vi.fn(async () => response()),
  };
  (await cache.read(a)).file?.release();
  (await cache.read(b)).file?.release();
  const changes = vi.fn();
  cache.subscribe(changes);
  const pending = deferred<ConditionalImage>();
  const read = cache.read(
    { ...a, fetch: () => pending.promise },
    { force: true },
  );
  const rejected = expect(read).rejects.toMatchObject({ code: "forbidden" });
  await vi.waitFor(() => expect(storage.read).toHaveBeenCalled());
  // A real peer has committed this before publishing the message.
  await storage.invalidate("alice", a.key);
  notify({ scope: "alice", key: a.key, reason: "forbidden" });
  await rejected;
  expect(storage.invalidate).toHaveBeenCalledOnce();
  expect(changes).toHaveBeenCalledWith({
    kind: "denied",
    scope: "alice",
    key: a.key,
    reason: "forbidden",
  });
  const untouched = await cache.read(b);
  expect(untouched.source).toBe("disk");
  expect(b.fetch).toHaveBeenCalledOnce();
  untouched.file?.release();
  pending.resolve(response());
  cache.dispose();
  expect(stop).toHaveBeenCalledOnce();
});

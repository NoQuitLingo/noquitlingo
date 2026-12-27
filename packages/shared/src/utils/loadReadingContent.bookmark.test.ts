import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReadingProgressResolution } from "@noquitlingo/api";
import {
  CACHE_RESTORE_HEAD_START_MS,
  ClientReadCache,
} from "../clientCache/clientReadCache";
import { chapterContentKey } from "../clientCache/localRetention";
import { createCacheScope } from "../clientCache/identity";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import {
  readingCoreResource,
  type ReadingCore,
} from "../clientCache/resources/readingCore";
import { loadReadingContent } from "./loadReadingContent";
import {
  createReadingBookmarkController,
  readingBookmarkIdentity,
  type ReadingBookmarkController,
} from "./readingBookmarkController";
import { createReadingProgressBinding } from "./readingProgressBinding";

const sourceId = "epub:book@u8:0";
const scopeA = createCacheScope("https://bookmark.test", "a"),
  scopeB = createCacheScope("https://bookmark.test", "b");
const first = "a".repeat(64),
  second = "b".repeat(64);
const coreResponse = (revision = first) =>
  Response.json(
    {
      requested_source_id: sourceId,
      id: sourceId,
      source_type: "epub",
      core_revision: revision,
      title: "Saved chapter",
      full_text: "One. Two.",
      sentence_count: 2,
      blocks: [
        { type: "paragraph", text: "One. Two.", sentences: ["One.", "Two."] },
      ],
      metadata: { filename: "book.epub", artifact_key: revision },
    },
    {
      headers: {
        "X-NoQuitLingo-Local-Retention": "v1",
        "X-NoQuitLingo-Content-Key": chapterContentKey(sourceId, false),
        "X-NoQuitLingo-Content-Revision": revision,
        ETag: `"${revision}"`,
        "Cache-Control": "private, max-age=0",
      },
    },
  );
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
let cache: ClientReadCache;
let contentStorage: ReturnType<typeof createMemoryCacheStorage>;
let request: ReturnType<
  typeof vi.fn<(path: string, init: RequestInit) => Promise<Response>>
>;
const bookmarks: ReadingBookmarkController[] = [];
const bookmarkRows = new Map<string, string>();
const resource = () =>
  readingCoreResource(request, {
    sourceId,
    locale: "en-US",
    includeSentences: false,
  });
function createBookmark(core: ReadingCore) {
  const admission = cache.getAdmission();
  const identity = readingBookmarkIdentity(core);
  const bookmark = createReadingBookmarkController({
    binding: createReadingProgressBinding(
      admission.scope!,
      () => cache.getAdmission() === admission,
    ),
    identity,
    signal: new AbortController().signal,
    storage: {
      getItem: async (key) => bookmarkRows.get(key) ?? null,
      setItem: async (key, value) => {
        bookmarkRows.set(key, value);
      },
      removeItem: async (key) => {
        bookmarkRows.delete(key);
      },
      readReadingProgressKeys: () => [...bookmarkRows.keys()],
    },
    transport: {
      resolve: async (input) =>
        ({
          source_type: "epub",
          source_id: sourceId,
          requested_source_id: sourceId,
          document_revision: identity.documentRevision,
          anchor: input.anchor,
          total: 2,
          content_version: identity.coreRevision,
          progress_version: second,
          progress: {
            source_type: "epub",
            source_id: sourceId,
            anchor: { kind: "sentence", index: 1 },
            updated_at: null,
            is_completed: false,
          },
        }) satisfies ReadingProgressResolution,
      send: async () => {
        throw new Error("unexpected bookmark replay");
      },
    },
  });
  bookmarks.push(bookmark);
  return Promise.resolve(bookmark);
}
const open = (force = false) =>
  loadReadingContent({
    cache,
    request,
    sourceId,
    locale: "en-US",
    signal: new AbortController().signal,
    createBookmark,
    force,
  });
const warm = () =>
  cache.prefetch(resource(), { signal: new AbortController().signal });
beforeEach(() => {
  vi.useFakeTimers();
  contentStorage = createMemoryCacheStorage();
  cache = new ClientReadCache(contentStorage);
  cache.setScope(scopeA);
  request = vi.fn(async () => coreResponse());
});
afterEach(() => {
  bookmarks.splice(0).forEach((bookmark) => bookmark.dispose());
  bookmarkRows.clear();
  cache.dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("Reading bookmark entry content acquisition", () => {
  it.each([false, true])(
    "does not reread a newly acquired current core after bookmark.open (force=%s)",
    async (force) => {
      const original = contentStorage.read;
      const disk = vi
        .spyOn(contentStorage, "read")
        .mockImplementation(async (...args) => {
          if (disk.mock.calls.length >= 3)
            await new Promise((resolve) =>
              setTimeout(resolve, CACHE_RESTORE_HEAD_START_MS + 50),
            );
          return original(...args);
        });
      const loaded = await open(force);
      await vi.advanceTimersByTimeAsync(CACHE_RESTORE_HEAD_START_MS + 200);
      expect(loaded.article.metadata.resume_anchor).toEqual({
        kind: "sentence",
        index: 1,
      });
      expect(loaded.core.core_revision).toBe(first);
      expect(request).toHaveBeenCalledTimes(1);
      expect(disk).toHaveBeenCalledTimes(2); // disk-only miss, then the one foreground acquisition
    },
  );

  it("restores a fresh current core through a slow bounded disk lookup without another network request", async () => {
    await warm();
    const original = contentStorage.read;
    const disk = vi
      .spyOn(contentStorage, "read")
      .mockImplementation(async (...args) => {
        await new Promise((resolve) =>
          setTimeout(resolve, CACHE_RESTORE_HEAD_START_MS + 50),
        );
        return original(...args);
      });
    const opening = open();
    await vi.advanceTimersByTimeAsync(CACHE_RESTORE_HEAD_START_MS + 51);
    const loaded = await opening;
    await vi.advanceTimersByTimeAsync(CACHE_RESTORE_HEAD_START_MS + 200);
    expect(loaded.core.core_revision).toBe(first);
    expect(request).toHaveBeenCalledTimes(1);
    expect(disk).toHaveBeenCalledTimes(1);
  });

  it.each(["stale", "forced"])(
    "still validates a %s disk restore without replacing its frozen bookmark or revision",
    async (mode) => {
      await warm();
      if (mode === "stale") await vi.advanceTimersByTimeAsync(3_600_001);
      const pending = deferred<Response>();
      request.mockReturnValue(pending.promise);
      const loaded = await open(mode === "forced");
      await vi.advanceTimersByTimeAsync(0);
      expect(request).toHaveBeenCalledTimes(2);
      expect(loaded.core.core_revision).toBe(first);
      expect(loaded.article.metadata.resume_anchor).toEqual({
        kind: "sentence",
        index: 1,
      });
      pending.resolve(coreResponse(second));
      const updated = await cache.read(resource());
      expect(updated.data.core_revision).toBe(second);
      expect(loaded.core.core_revision).toBe(first);
      expect(loaded.bookmark?.getSnapshot().initialAnchor).toEqual({
        kind: "sentence",
        index: 1,
      });
      expect(request).toHaveBeenCalledTimes(2);
    },
  );

  it("preserves authoritative denial from stale validation rather than treating the saved core as fresh", async () => {
    await warm();
    await vi.advanceTimersByTimeAsync(3_600_001);
    request.mockImplementation(async () => new Response(null, { status: 403 }));
    const denied = vi.fn();
    cache.subscribe((change) => {
      if (change.kind === "denied") denied(change);
    });
    await open();
    await vi.advanceTimersByTimeAsync(0);
    expect(denied).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: "forbidden",
        domains: ["reading-core"],
      }),
    );
    await expect(
      cache.read(resource(), { cacheOnly: true }),
    ).rejects.toMatchObject({ code: "unavailable" });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("retires a delayed bookmark entry across A to B to A without starting its old validation", async () => {
    await warm();
    await vi.advanceTimersByTimeAsync(3_600_001);
    const pending = deferred<ReadingBookmarkController>();
    const opening = loadReadingContent({
      cache,
      request,
      sourceId,
      locale: "en-US",
      signal: new AbortController().signal,
      createBookmark: async (core) => {
        const bookmark = await createBookmark(core);
        await pending.promise;
        return bookmark;
      },
    });
    const rejected = expect(opening).rejects.toMatchObject({
      code: "obsolete",
    });
    await vi.advanceTimersByTimeAsync(0);
    cache.setScope(scopeB);
    cache.setScope(scopeA);
    pending.resolve(bookmarks[0]);
    await rejected;
    expect(request).toHaveBeenCalledTimes(1);
  });
});

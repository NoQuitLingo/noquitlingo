import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import { audiobookApi } from "@noquitlingo/api";
import { bindLocalDataRuntime, LocalDataRuntime } from "../runtime";
import type { PreparationRecipe } from "../contracts";
import {
  CACHE_RESTORE_HEAD_START_MS,
  ClientReadCache,
} from "../../clientCache/clientReadCache";
import { CLIENT_CACHE_LIMITS } from "../../clientCache/policies";
import { playerCoreResource } from "../../clientCache/resources/playerCore";
import {
  createSqliteCacheStorage,
  type CacheSqlConnection,
  type CacheSqlDatabase,
} from "../../clientCache/sqliteStorage";
import type {
  CacheStorageSnapshot,
  ClientCacheStorage,
} from "../../clientCache/types";
import { createMemoryCacheStorage } from "../../clientCache/memoryStorage";
import { createLocalSqliteFixture } from "../testing/sqliteFixture";
import { createCacheScope } from "../../clientCache/identity";
import {
  audiobookBookResource,
  audiobookTranscriptResource,
  projectAudiobookBook,
  rememberActiveAudio,
  registerAudioContent,
  retryActiveAudioPreparation,
} from "./audio";
import { pageImageRetentionKey } from "../../clientCache/media/pageImageDescriptor";
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
});
const book = (count = 230) => ({
  id: "rss-book",
  title: "Book",
  chapters: Array.from({ length: count }, (_, index) => ({
    track_id: `track-${index}`,
    track_index: index,
    display_order: index,
    title: `Chapter ${index}`,
    duration_seconds: 30,
    start_time_seconds: 0,
    end_time_seconds: null,
    file_size_bytes: 123,
    mime_type: "audio/mpeg",
    availability: "available" as const,
    transcript_status: "ready" as const,
    media_revision: "a".repeat(64),
    audio_url: "https://private.test/?token=secret",
  })),
});
it("publishes chapter pages atomically and restores every saved chapter after a failed refresh", async () => {
  const { storage, close } = await createLocalSqliteFixture();
  cleanups.push(close);
  const runtime = new LocalDataRuntime(async () => storage);
  runtime.setAvailable(false);
  cleanups.push(() => runtime.dispose());
  const scope = createCacheScope("https://audio.test", "a");
  runtime.setScope(scope);
  const resource = audiobookBookResource("rss-book"),
    context = await runtime.context();
  vi.spyOn(audiobookApi, "fetchBookDetails").mockResolvedValue(book());
  await resource.synchronize(context);
  expect((await resource.read(context)).data?.chapters).toHaveLength(230);
  vi.mocked(audiobookApi.fetchBookDetails).mockResolvedValue(book(231));
  let writes = 0;
  const failing = {
    ...context,
    commit: async (batch: Parameters<typeof context.commit>[0]) => {
      if (++writes === 2) throw new Error("disk-full");
      return context.commit(batch);
    },
  };
  await expect(resource.synchronize(failing)).rejects.toThrow("disk-full");
  runtime.setScope(null);
  runtime.setScope(scope);
  expect(
    (await resource.read(await runtime.context())).data?.chapters,
  ).toHaveLength(230);
  runtime.setScope(createCacheScope("https://audio.test", "b"));
  expect((await resource.read(await runtime.context())).data).toBeUndefined();
});
it("batches immutable chapter pages while preserving published order and revision guards", async () => {
  const { storage, close } = await createLocalSqliteFixture();
  cleanups.push(close);
  const runtime = new LocalDataRuntime(async () => storage);
  runtime.setAvailable(false);
  cleanups.push(() => runtime.dispose());
  runtime.setScope(createCacheScope("https://audio.test", "a"));
  const resource = audiobookBookResource("rss-book"),
    context = await runtime.context();
  vi.spyOn(audiobookApi, "fetchBookDetails").mockResolvedValue(book(1001));
  await resource.synchronize(context);
  const query = vi.fn(async (options: Parameters<typeof context.query>[0]) => {
    const result = await context.query(options);
    return { ...result, records: [...result.records].reverse() };
  });
  const read = await resource.read({ ...context, query });
  expect(query).toHaveBeenCalledTimes(2);
  expect(query.mock.calls[1][0].ids).toHaveLength(11);
  expect(read.data?.chapters.map((chapter) => chapter.track_index)).toEqual(
    Array.from({ length: 1001 }, (_, index) => index),
  );
  for (const broken of ["missing", "revision"] as const) {
    const guarded = await resource.read({
      ...context,
      query: async (options) => {
        const result = await context.query(options);
        if (options.collection !== "library-units") return result;
        return {
          ...result,
          records:
            broken === "missing"
              ? result.records.slice(1)
              : result.records.map((row, index) =>
                  index === 0 ? { ...row, revision: "different" } : row,
                ),
        };
      },
    });
    expect(guarded).toEqual({ complete: false });
  }
});
it("does not persist transport URLs in audiobook metadata", () => {
  const projected = projectAudiobookBook(book(1), "rss-book");
  expect(projected.chapters[0]).not.toHaveProperty("audio_url");
});
it("binds completed RSS transcript retention to both source and transcript revision", async () => {
  const source = "a".repeat(64),
    transcript = "b".repeat(64);
  const payload = {
    track_id: "track",
    status: "ready",
    source_revision: source,
    transcript_revision: transcript,
    segments: [{ start_time: 0, end_time: 1, text: "Saved" }],
    job: { token: "private" },
  };
  const request = vi.fn().mockResolvedValue(
    new Response(JSON.stringify(payload), {
      headers: {
        "X-NoQuitLingo-Local-Retention": "v1",
        "X-NoQuitLingo-Content-Key": "audiobook-transcript/rss-book%2Ftrack/v1",
        "X-NoQuitLingo-Content-Revision": `${source}:${transcript}`,
        ETag: `W/"${"c".repeat(64)}"`,
        "Cache-Control": "private, max-age=0",
      },
    }),
  );
  const resource = audiobookTranscriptResource(request, "rss-book", "track");
  const read = await resource.fetch({
    signal: new AbortController().signal,
    validators: {},
  });
  expect(read.status).toBe("modified");
  if (read.status === "modified") {
    expect(read.data.job).toBeNull();
    expect(read.retention?.revision).toBe(`${source}:${transcript}`);
  }
  expect(request.mock.calls[0][0]).toContain("retained_result=true");
});
it("page retention identity excludes credentials but requires an exact revision", () => {
  const uri = `https://pages.test/api/content/asset?source_id=pdf%3Abook%3A0&path=pages%2F1&document_revision=sha256:${"a".repeat(64)}&token=secret`;
  expect(pageImageRetentionKey(uri, "https://pages.test")).toBe(
    `page-image/pdf%3Abook%3A0/pages%2F1/sha256:${"a".repeat(64)}`,
  );
  expect(
    pageImageRetentionKey(
      uri.replace("document_revision=", "missing="),
      "https://pages.test",
    ),
  ).toBeUndefined();
});

const audioScope = createCacheScope("https://audio-preparation.test", "a");
const activeTarget = {
  sourceType: "podcast" as const,
  contentId: "7",
  trackIndex: 0,
  locale: "en-US",
};
const retainedPlayer = (id = "7") =>
  new Response(
    JSON.stringify({
      id: `podcast:${id}`,
      source_type: "podcast",
      title: "Saved transcript",
      metadata: {
        local_content_revision: "a".repeat(64),
        transcript_revision: "a".repeat(64),
      },
      blocks: [
        {
          type: "audio_segment",
          text: "Saved words",
          start_time: 0,
          end_time: 1,
        },
      ],
    }),
    {
      headers: {
        "X-NoQuitLingo-Local-Retention": "v1",
        "X-NoQuitLingo-Content-Key": `player-core/podcast%3A${id}/v1`,
        "X-NoQuitLingo-Content-Revision": "a".repeat(64),
        ETag: `"${"a".repeat(64)}"`,
        "Cache-Control": "private, max-age=0",
      },
    },
  );
const missingPublication = () =>
  Response.json({
    transcripts: { 7: { revision: "missing", available: false } },
    // Job completion does not establish that usable subtitles were published.
    jobs: { 7: { id: "job", episode_id: 7, status: "completed" } },
  });
function unretainedPlayer(id = "7") {
  const response = retainedPlayer(id);
  for (const header of [
    "X-NoQuitLingo-Local-Retention",
    "X-NoQuitLingo-Content-Key",
    "X-NoQuitLingo-Content-Revision",
  ])
    response.headers.delete(header);
  return response;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function audioRecipeFixture() {
  const { storage, close } = await createLocalSqliteFixture();
  cleanups.push(close);
  const cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(audioScope);
  cleanups.push(() => cache.dispose());
  const runtime = bindLocalDataRuntime(cache, async () => storage);
  runtime.setAvailable(false);
  cleanups.push(() => runtime.dispose());
  let recipe!: PreparationRecipe;
  vi.spyOn(runtime, "registerRecipe").mockImplementation((value) => {
    recipe = value;
    return () => undefined;
  });
  const request = vi.fn(async (_path: string, _init?: RequestInit) =>
    retainedPlayer(),
  );
  cleanups.push(registerAudioContent(runtime, cache, request));
  const context = await runtime.context();
  await rememberActiveAudio(cache, activeTarget);
  return { cache, runtime, recipe, request, context };
}
// Real product cache schema/transactions, not an in-memory content snapshot.
async function openAudioContentStorage(filename: string) {
  const database = new DatabaseSync(filename);
  const connection: CacheSqlConnection = {
    async run(query, values = []) {
      database.prepare(query).run(...values);
    },
    async all<T>(query: string, values = []) {
      return database.prepare(query).all(...values) as T[];
    },
  };
  let tail: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const result = tail.catch(() => undefined).then(work);
    tail = result;
    return result;
  };
  const driver: CacheSqlDatabase = {
    run: (query, values) => serial(() => connection.run(query, values)),
    all: <T>(
      query: string,
      values?: Parameters<CacheSqlConnection["all"]>[1],
    ) => serial(() => connection.all<T>(query, values)),
    transaction: (work) =>
      serial(async () => {
        database.exec("BEGIN IMMEDIATE");
        try {
          const result = await work(connection);
          database.exec("COMMIT");
          return result;
        } catch (error) {
          database.exec("ROLLBACK");
          throw error;
        }
      }),
  };
  return {
    storage: await createSqliteCacheStorage(driver),
    async close() {
      await tail.catch(() => undefined);
      database.close();
    },
  };
}
async function reopenedAudioRecipeFixture() {
  const directory = mkdtempSync(join(tmpdir(), "audio-cache-reopen-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  let clockOffsetMs = 0;
  const request = vi.fn(async (path: string, _init?: RequestInit) => {
    expect(path).toBe("/api/content/player/podcast/7?core=true");
    return retainedPlayer();
  });
  const resource = playerCoreResource(request, activeTarget);
  async function open() {
    const sql = await createLocalSqliteFixture(
      join(directory, "client-data.sqlite"),
    );
    const content = await openAudioContentStorage(
      join(directory, "client-content.sqlite"),
    );
    const cache = new ClientReadCache(content.storage, {
      now: () => Date.now() + clockOffsetMs,
    });
    cache.setScope(audioScope);
    const runtime = bindLocalDataRuntime(cache, async () => sql.storage);
    runtime.setAvailable(false);
    let recipe!: PreparationRecipe;
    vi.spyOn(runtime, "registerRecipe").mockImplementation((value) => {
      recipe = value;
      return () => undefined;
    });
    const unregister = registerAudioContent(runtime, cache, request);
    let closed = false;
    const close = async () => {
      if (closed) return;
      closed = true;
      unregister();
      runtime.dispose();
      cache.dispose();
      await content.close();
      sql.close();
    };
    cleanups.push(close);
    return {
      cache,
      runtime,
      recipe,
      context: await runtime.context(),
      contentStorage: content.storage,
      close,
    };
  }
  let owner = await open();
  await rememberActiveAudio(owner.cache, activeTarget);
  return {
    owner: () => owner,
    resource,
    request,
    ageBy: (milliseconds: number) => {
      clockOffsetMs += milliseconds;
    },
    async reopen() {
      // Physical connections, live cache, recipe and admission all retire. Only
      // the same scoped resource and two actual database files survive restart.
      await owner.close();
      owner = await open();
      return owner;
    },
  };
}
function holdAudioDiskRead(storage: ClientCacheStorage) {
  const read = storage.read.bind(storage);
  const reached = deferred<CacheStorageSnapshot>(),
    resume = deferred<void>();
  let elapsedMs = 0;
  vi.spyOn(storage, "read").mockImplementationOnce(async (...args) => {
    const started = performance.now();
    const snapshot = await read(...args);
    reached.resolve(snapshot);
    await resume.promise;
    elapsedMs = performance.now() - started;
    return snapshot;
  });
  return {
    reached: reached.promise,
    release: () => resume.resolve(),
    elapsedMs: () => elapsedMs,
  };
}
it("restores fresh retained audio from reopened files without a request when disk exceeds the 100ms head start", async () => {
  const fixture = await reopenedAudioRecipeFixture();
  const first = fixture.owner();
  await first.recipe.run(first.context);
  const saved = await first.context.checkpoint("audio:active");
  const acquired = await first.cache.read(fixture.resource, {
    cacheOnly: true,
  });
  expect(acquired).toMatchObject({
    retained: true,
    stale: false,
    source: "disk",
  });
  expect(fixture.request).toHaveBeenCalledTimes(1);
  const owner = await fixture.reopen();
  expect(await owner.context.checkpoint("audio:active")).toEqual(saved);
  expect(
    (
      await owner.context.query({
        collection: "open-targets",
        ids: ["audio:active"],
        limit: 1,
      })
    ).records[0]?.value,
  ).toEqual({
    sourceType: "podcast",
    contentId: "7",
    trackIndex: 0,
  });
  const prefetch = vi.spyOn(owner.cache, "prefetch");
  const reads = vi.spyOn(owner.cache, "read");
  const disk = holdAudioDiskRead(owner.contentStorage);
  const running = owner.recipe.run(owner.context);
  try {
    expect((await disk.reached).entry?.validatedAt).toBe(acquired.updatedAt);
    // Delay the actual SQLite result, never manufacture a successful cache read.
    await delay(CACHE_RESTORE_HEAD_START_MS + 150);
    expect(fixture.request).toHaveBeenCalledTimes(1);
    expect(prefetch).not.toHaveBeenCalled();
    expect(await owner.context.checkpoint("audio:active")).toEqual(saved);
  } finally {
    disk.release();
    await running;
  }
  expect(disk.elapsedMs()).toBeGreaterThan(CACHE_RESTORE_HEAD_START_MS);
  expect(reads.mock.calls.map(([, options]) => options?.cacheOnly)).toEqual([
    true,
  ]);
  expect(await reads.mock.results[0].value).toMatchObject({
    retained: true,
    stale: false,
    source: "disk",
    updatedAt: acquired.updatedAt,
    data: { blocks: [{ text: "Saved words" }] },
  });
  expect(fixture.request).toHaveBeenCalledTimes(1);
  expect(await owner.context.checkpoint("audio:active")).toMatchObject({
    id: "audio:active",
    recipe: 1,
    snapshot: saved!.snapshot,
    cursor: null,
    coverage: "complete",
    synchronizedAt: expect.any(Number),
  });
});
it("acquires a genuinely missing transcript after reopen and verifies retained disk bytes before readiness", async () => {
  const fixture = await reopenedAudioRecipeFixture();
  const owner = await fixture.reopen();
  const reads = vi.spyOn(owner.cache, "read"),
    prefetch = vi.spyOn(owner.cache, "prefetch");
  await owner.recipe.run(owner.context);
  expect(fixture.request).toHaveBeenCalledTimes(1);
  expect(prefetch).toHaveBeenCalledTimes(1);
  expect(reads.mock.calls.map(([, options]) => options?.cacheOnly)).toEqual([
    true,
    undefined,
    true,
  ]);
  await expect(reads.mock.results[0].value).rejects.toMatchObject({
    code: "unavailable",
  });
  expect(await reads.mock.results.at(-1)!.value).toMatchObject({
    retained: true,
    source: "disk",
    stale: false,
  });
  expect(await owner.context.checkpoint("audio:active")).toMatchObject({
    coverage: "complete",
  });
});
it.each(["aged-retained", "refreshed-retained", "aged-unretained"] as const)(
  "revalidates %s transcript bytes after physical reopen rather than treating cache-only restoration as freshness",
  async (state) => {
    const fixture = await reopenedAudioRecipeFixture();
    const first = fixture.owner();
    if (state === "aged-unretained")
      fixture.request.mockImplementationOnce(async () => unretainedPlayer());
    await first.recipe.run(first.context);
    const original = await first.cache.read(fixture.resource, {
      cacheOnly: true,
    });
    expect(original).toMatchObject({
      retained: state !== "aged-unretained",
      stale: false,
      source: "disk",
    });
    if (state === "refreshed-retained")
      await first.cache.refresh(["player-core"]);
    else fixture.ageBy(CLIENT_CACHE_LIMITS.domains["player-core"].freshMs + 1);
    const owner = await fixture.reopen();
    const reads = vi.spyOn(owner.cache, "read"),
      prefetch = vi.spyOn(owner.cache, "prefetch");
    fixture.request.mockImplementationOnce(async (_path, init) => {
      expect(init?.headers).toMatchObject({
        "If-None-Match": `"${"a".repeat(64)}"`,
      });
      return state === "aged-unretained"
        ? retainedPlayer()
        : new Response(null, {
            status: 304,
            headers: retainedPlayer().headers,
          });
    });
    await owner.recipe.run(owner.context);
    expect(await reads.mock.results[0].value).toMatchObject({
      retained: state !== "aged-unretained",
      stale: true,
      source: "disk",
      updatedAt: original.updatedAt,
    });
    expect(prefetch).toHaveBeenCalledTimes(1);
    expect(fixture.request).toHaveBeenCalledTimes(2);
    expect(await reads.mock.results.at(-1)!.value).toMatchObject({
      retained: true,
      stale: false,
      source: "disk",
    });
    expect((await reads.mock.results.at(-1)!.value).updatedAt).toBeGreaterThan(
      original.updatedAt,
    );
    expect(await owner.context.checkpoint("audio:active")).toMatchObject({
      coverage: "complete",
    });
    // The successfully committed revalidation, not the restoration, renews age.
    await owner.recipe.run(owner.context);
    expect(fixture.request).toHaveBeenCalledTimes(2);
    expect(prefetch).toHaveBeenCalledTimes(1);
  },
);
it("still offers fresh unretained disk text to preparation without claiming retained readiness", async () => {
  const fixture = await reopenedAudioRecipeFixture();
  fixture.request.mockImplementation(async () => unretainedPlayer());
  const first = fixture.owner();
  await first.cache.prefetch(fixture.resource, {
    signal: first.context.signal,
  });
  const owner = await fixture.reopen();
  const reads = vi.spyOn(owner.cache, "read");
  const prefetch = vi.spyOn(owner.cache, "prefetch");
  await owner.recipe.run(owner.context);
  expect(await reads.mock.results[0].value).toMatchObject({
    retained: false,
    stale: false,
    source: "disk",
  });
  expect(prefetch).toHaveBeenCalledTimes(1);
  expect(await reads.mock.results.at(-1)!.value).toMatchObject({
    retained: false,
    source: "disk",
  });
  expect(await owner.context.checkpoint("audio:active")).toMatchObject({
    coverage: "partial",
  });
  expect(fixture.request).toHaveBeenCalledTimes(1);
});
it("cannot make transient no-store acquisition a durable audio readiness receipt", async () => {
  const fixture = await reopenedAudioRecipeFixture();
  fixture.request.mockImplementation(async () => {
    const response = unretainedPlayer();
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  });
  await fixture.owner().cache.prefetch(fixture.resource, {
    signal: fixture.owner().context.signal,
  });
  const owner = await fixture.reopen();
  const prefetch = vi.spyOn(owner.cache, "prefetch");
  await expect(owner.recipe.run(owner.context)).rejects.toMatchObject({
    code: "unavailable",
  });
  expect(fixture.request).toHaveBeenCalledTimes(2);
  expect(prefetch).toHaveBeenCalledTimes(1);
  expect(await owner.context.checkpoint("audio:active")).toBeNull();
  expect(await owner.cache.usage()).toMatchObject({ entries: 0 });
});
it.each(["denial", "explicit-Retry", "cancellation", "A-B-A"] as const)(
  "fences delayed real cache-only audio restoration on %s without falling through to acquisition",
  async (retirement) => {
    const fixture = await reopenedAudioRecipeFixture();
    const first = fixture.owner();
    await first.cache.prefetch(fixture.resource, {
      signal: first.context.signal,
    });
    const owner = await fixture.reopen();
    const prefetch = vi.spyOn(owner.cache, "prefetch");
    const disk = holdAudioDiskRead(owner.contentStorage);
    const caller = new AbortController();
    const running = owner.recipe.run({
      ...owner.context,
      signal: caller.signal,
    });
    const rejected = expect(running).rejects.toMatchObject({
      code: "obsolete",
    });
    try {
      expect((await disk.reached).entry?.retention?.kind).toBe("revision");
      if (retirement === "denial")
        await owner.cache.invalidateScope(
          audioScope,
          ["player-core"],
          "forbidden",
        );
      else if (retirement === "explicit-Retry")
        await retryActiveAudioPreparation(
          owner.cache,
          activeTarget,
          async () => undefined,
        );
      else if (retirement === "cancellation") caller.abort();
      else {
        owner.cache.setScope(
          createCacheScope("https://audio-preparation.test", "b"),
        );
        owner.cache.setScope(audioScope);
      }
    } finally {
      disk.release();
    }
    await rejected;
    expect(fixture.request).toHaveBeenCalledTimes(1);
    expect(prefetch).not.toHaveBeenCalled();
    const current = await owner.runtime.context();
    expect(await current.checkpoint("audio:active")).toBeNull();
    if (retirement === "denial") {
      for (let turn = 0; turn < 3; turn++)
        expect(await owner.recipe.run(current)).toBe(false);
      expect(fixture.request).toHaveBeenCalledTimes(1);
      await retryActiveAudioPreparation(owner.cache, activeTarget, () =>
        owner.cache.read(fixture.resource, { force: true }),
      );
    }
    await owner.recipe.run(current);
    expect(fixture.request).toHaveBeenCalledTimes(
      retirement === "denial" ? 2 : 1,
    );
    expect(await current.checkpoint("audio:active")).toMatchObject({
      coverage: "complete",
    });
  },
);
it.each([
  "unauthorized",
  "forbidden",
  "not-found",
  "revision-changed",
] as const)(
  "keeps audio preparation suppressed after %s until explicit Retry",
  async (reason) => {
    const { cache, runtime, recipe, request, context } =
      await audioRecipeFixture();
    await recipe.run(context);
    expect(request).toHaveBeenCalledTimes(1);
    expect(await context.checkpoint("audio:active")).toMatchObject({
      coverage: "complete",
    });
    await cache.invalidateScope(audioScope, ["player-core"], reason);
    await rememberActiveAudio(cache, { ...activeTarget, contentId: "8" });
    runtime.requestRefresh();
    for (let turn = 0; turn < 3; turn++)
      expect(await recipe.run(context)).toBe(false);
    expect(request).toHaveBeenCalledTimes(1);
    expect(
      (
        await context.query({
          collection: "open-targets",
          ids: ["audio:active"],
          limit: 1,
        })
      ).records[0]?.value,
    ).toMatchObject({ contentId: "7" });
    expect(await cache.usage()).toMatchObject({ entries: 0 });
    await retryActiveAudioPreparation(cache, activeTarget, () =>
      cache.read(playerCoreResource(request, activeTarget), { force: true }),
    );
    await recipe.run(context);
    expect(request).toHaveBeenCalledTimes(2);
    expect(await context.checkpoint("audio:active")).toMatchObject({
      coverage: "complete",
    });
  },
);
it.each(["denial", "A-B-A", "navigation"] as const)(
  "retires an unsettled foreground Retry handoff after %s",
  async (retirement) => {
    const { cache, runtime, recipe, request, context } =
      await audioRecipeFixture();
    const response = deferred<void>();
    const retry = retryActiveAudioPreparation(
      cache,
      activeTarget,
      () => response.promise,
    );
    const running = recipe.run(context);
    const rejected = expect(running).rejects.toMatchObject({
      code: "obsolete",
    });
    if (retirement === "denial")
      await cache.invalidateScope(audioScope, ["player-core"], "forbidden");
    else if (retirement === "A-B-A") {
      cache.setScope(createCacheScope("https://audio-preparation.test", "b"));
      cache.setScope(audioScope);
    } else
      await rememberActiveAudio(cache, { ...activeTarget, contentId: "8" });
    response.resolve();
    await retry;
    await rejected;
    expect(request).not.toHaveBeenCalled();
    const current = await runtime.context();
    expect(await current.checkpoint("audio:active")).toBeNull();
    expect(
      (
        await current.query({
          collection: "open-targets",
          ids: ["audio:active"],
          limit: 1,
        })
      ).records[0]?.value,
    ).toMatchObject({ contentId: retirement === "navigation" ? "8" : "7" });
  },
);

it("keeps ordinary audio preparation available after unrelated denial and explicit cache clearing", async () => {
  const { cache, recipe, request, context } = await audioRecipeFixture();
  await cache.invalidateScope(audioScope, ["podcast-catalog"], "forbidden");
  await recipe.run(context);
  await cache.invalidate(["player-core"]);
  await recipe.run(context);
  expect(request).toHaveBeenCalledTimes(2);
});
it("does not start a delayed recipe read after a live owner has withdrawn content", async () => {
  const { cache, recipe, request, context } = await audioRecipeFixture();
  const reached = deferred<void>(),
    resume = deferred<void>();
  const running = recipe.run({
    ...context,
    query: async (query) => {
      const result = await context.query(query);
      reached.resolve();
      await resume.promise;
      return result;
    },
  });
  await reached.promise;
  await cache.invalidateScope(audioScope, ["player-core"], "forbidden");
  const rejected = expect(running).rejects.toMatchObject({ code: "obsolete" });
  resume.resolve();
  await rejected;
  expect(request).not.toHaveBeenCalled();
  expect(await context.checkpoint("audio:active")).toBeNull();
});
it("does not turn a settled prefetch into a readiness receipt after denial or Retry rotates its fence", async () => {
  const { cache, recipe, request, context } = await audioRecipeFixture();
  const prefetch = cache.prefetch.bind(cache);
  const reached = deferred<void>(),
    resume = deferred<void>();
  vi.spyOn(cache, "prefetch").mockImplementation(async (resource, options) => {
    const result = await prefetch(resource, options);
    reached.resolve();
    await resume.promise;
    return result;
  });
  const running = recipe.run(context);
  await reached.promise;
  await cache.invalidateScope(audioScope, ["player-core"], "forbidden");
  await retryActiveAudioPreparation(cache, activeTarget, async () => undefined);
  const rejected = expect(running).rejects.toMatchObject({ code: "obsolete" });
  resume.resolve();
  await rejected;
  expect(request).toHaveBeenCalledTimes(1);
  expect(await context.checkpoint("audio:active")).toBeNull();
  expect(await cache.usage()).toMatchObject({ entries: 0 });
});
it("fences late audio preparation across A to B to A while admitting a new A owner", async () => {
  const { cache, runtime, recipe, request, context } =
    await audioRecipeFixture();
  const reached = deferred<void>(),
    resume = deferred<void>();
  const running = recipe.run({
    ...context,
    query: async (query) => {
      const result = await context.query(query);
      reached.resolve();
      await resume.promise;
      return result;
    },
  });
  await reached.promise;
  cache.setScope(createCacheScope("https://audio-preparation.test", "b"));
  cache.setScope(audioScope);
  const current = await runtime.context();
  const rejected = expect(running).rejects.toMatchObject({ code: "obsolete" });
  resume.resolve();
  await rejected;
  expect(request).not.toHaveBeenCalled();
  await recipe.run(current);
  expect(request).toHaveBeenCalledTimes(1);
});
it("persists confirmed missing subtitles across restart and allows one explicit retry before suspending again", async () => {
  const fixture = await reopenedAudioRecipeFixture();
  fixture.request.mockImplementation(async (path, init) => {
    if (path === "/api/podcast/transcription-jobs/batch") {
      expect(JSON.parse(String(init?.body))).toEqual({ episode_ids: [7] });
      return missingPublication();
    }
    return new Response(null, { status: 400 });
  });
  const first = fixture.owner();
  await first.recipe.run(first.context);
  expect(await first.context.checkpoint("audio:active")).toMatchObject({
    cursor: { transcript: "missing" },
    coverage: "partial",
  });
  expect(fixture.request).toHaveBeenCalledTimes(2);
  const owner = await fixture.reopen();
  for (let turn = 0; turn < 3; turn++)
    expect(await owner.recipe.run(owner.context)).toBe(false);
  expect(fixture.request).toHaveBeenCalledTimes(2);
  expect(
    (await owner.context.query({ collection: "open-targets", limit: 1 }))
      .records[0]?.value,
  ).toMatchObject({ contentId: "7" });
  await expect(
    retryActiveAudioPreparation(owner.cache, activeTarget, () =>
      owner.cache.read(fixture.resource, { force: true }),
    ),
  ).rejects.toMatchObject({ code: "unavailable" });
  await owner.recipe.run(owner.context);
  await owner.recipe.run(owner.context);
  expect(fixture.request).toHaveBeenCalledTimes(4);
  fixture.request.mockImplementation(async () => retainedPlayer());
  await retryActiveAudioPreparation(owner.cache, activeTarget, () =>
    owner.cache.read(fixture.resource, { force: true }),
  );
  await owner.recipe.run(owner.context);
  expect(fixture.request).toHaveBeenCalledTimes(5);
  expect(await owner.context.checkpoint("audio:active")).toMatchObject({
    cursor: null,
    coverage: "complete",
  });
});
it("rechecks catalog publication without fetching missing bodies and resumes when subtitles become available", async () => {
  const { cache, recipe, context, request } = await audioRecipeFixture();
  let published = false;
  request.mockImplementation(async (path) => {
    if (path === "/api/podcast/transcription-jobs/batch")
      return published
        ? Response.json({
            transcripts: { 7: { revision: "a".repeat(64), available: true } },
            jobs: {},
          })
        : missingPublication();
    return published ? retainedPlayer() : new Response(null, { status: 400 });
  });
  await recipe.run(context);
  await cache.refresh(["podcast-catalog"]);
  await recipe.run(context);
  await recipe.run(context);
  expect(request.mock.calls.map(([path]) => path)).toEqual([
    "/api/content/player/podcast/7?core=true",
    "/api/podcast/transcription-jobs/batch",
    "/api/podcast/transcription-jobs/batch",
  ]);
  published = true;
  await cache.refresh(["podcast-catalog"]);
  await recipe.run(context);
  expect(request.mock.calls.slice(-2).map(([path]) => path)).toEqual([
    "/api/podcast/transcription-jobs/batch",
    "/api/content/player/podcast/7?core=true",
  ]);
  expect(await context.checkpoint("audio:active")).toMatchObject({
    cursor: null,
    coverage: "complete",
  });
});
it("resumes after foreground subtitle publication and does not suppress a different active episode", async () => {
  const { cache, recipe, context, request } = await audioRecipeFixture();
  request.mockImplementation(async (path) =>
    path === "/api/podcast/transcription-jobs/batch"
      ? missingPublication()
      : new Response(null, { status: 400 }),
  );
  await recipe.run(context);
  request.mockImplementation(async () => retainedPlayer());
  // The canonical publication owner refreshed core bytes before remembering
  // this target. No Retry is needed to consume those newly admitted subtitles.
  await cache.prefetch(playerCoreResource(request, activeTarget), {
    signal: context.signal,
  });
  await rememberActiveAudio(cache, activeTarget);
  await recipe.run(context);
  expect(await context.checkpoint("audio:active")).toMatchObject({
    cursor: null,
    coverage: "complete",
  });
  await cache.invalidate(["player-core"]);
  request.mockImplementation(async (path) =>
    path === "/api/podcast/transcription-jobs/batch"
      ? missingPublication()
      : new Response(null, { status: 400 }),
  );
  await recipe.run(context);
  await rememberActiveAudio(cache, { ...activeTarget, contentId: "8" });
  request.mockImplementation(async () => unretainedPlayer("8"));
  await recipe.run(context);
  expect(request.mock.calls.at(-1)?.[0]).toBe(
    "/api/content/player/podcast/8?core=true",
  );
});
it.each(["published", "foreign", "contradictory"] as const)(
  "keeps ordinary acquisition retryable when publication evidence is %s",
  async (evidence) => {
    const { recipe, context, request } = await audioRecipeFixture();
    request.mockImplementation(async (path) => {
      if (path !== "/api/podcast/transcription-jobs/batch")
        return new Response(null, { status: 400 });
      return Response.json({
        transcripts: {
          [evidence === "foreign" ? 8 : 7]: {
            revision: evidence === "published" ? "a".repeat(64) : "missing",
            available: evidence !== "foreign",
          },
        },
        jobs: {},
      });
    });
    await expect(recipe.run(context)).rejects.toMatchObject({
      code: evidence === "published" ? "unavailable" : "invalid-response",
    });
    expect(await context.checkpoint("audio:active")).toBeNull();
    request.mockImplementation(async () => retainedPlayer());
    await recipe.run(context);
    expect(request).toHaveBeenCalledTimes(3);
    expect(await context.checkpoint("audio:active")).toMatchObject({
      cursor: null,
      coverage: "complete",
    });
  },
);
it.each(["denial", "explicit-Retry", "cancellation", "A-B-A"] as const)(
  "does not publish a delayed missing-subtitle confirmation after %s",
  async (retirement) => {
    const { cache, runtime, recipe, context, request } =
      await audioRecipeFixture();
    const reached = deferred<void>(),
      resume = deferred<Response>();
    request.mockImplementation(async (path) => {
      if (path !== "/api/podcast/transcription-jobs/batch")
        return new Response(null, { status: 400 });
      reached.resolve();
      return resume.promise;
    });
    const caller = new AbortController();
    const running = recipe.run({ ...context, signal: caller.signal });
    await reached.promise;
    const rejected = expect(running).rejects.toMatchObject({
      code: "obsolete",
    });
    if (retirement === "denial")
      await cache.invalidateScope(audioScope, ["player-core"], "forbidden");
    else if (retirement === "explicit-Retry")
      await retryActiveAudioPreparation(
        cache,
        activeTarget,
        async () => undefined,
      );
    else if (retirement === "cancellation") caller.abort();
    else {
      cache.setScope(createCacheScope("https://audio-preparation.test", "b"));
      cache.setScope(audioScope);
    }
    resume.resolve(missingPublication());
    await rejected;
    expect(
      await (await runtime.context()).checkpoint("audio:active"),
    ).toBeNull();
  },
);
it("propagates authoritative acquisition failure and cannot retry it from another recipe turn", async () => {
  const { recipe, request, context } = await audioRecipeFixture();
  request.mockResolvedValue(new Response(null, { status: 403 }));
  await expect(recipe.run(context)).rejects.toMatchObject({
    code: "forbidden",
  });
  expect(await context.checkpoint("audio:active")).toBeNull();
  await recipe.run(context);
  expect(request).toHaveBeenCalledTimes(1);
});

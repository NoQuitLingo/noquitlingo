import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  apiGet,
  apiPost,
  apiPut,
  ApiError,
  RequestTimeoutError,
} from "@lumoralingo/api";
import { createCacheScope } from "../../clientCache/identity";
import type { CacheSqlConnection } from "../../clientCache/sqliteStorage";
import {
  type LocalBatch,
  type LocalCheckpoint,
  type LocalDataStorage,
  type LocalReadContext,
  type LocalRecord,
  type PreparationRecipe,
} from "../contracts";
import { createIndexedDbLocalDataStorage } from "../indexedDbStorage";
import { readLocalWindow } from "../records";
import { LocalDataRuntime } from "../runtime";
import { createSqliteLocalDataStorage } from "../sqliteStorage";
import { activityRecord } from "./activity";
import {
  projectDailyActivity,
  requestStatisticsRefresh,
  registerStatisticsPreparation,
  statisticsLocalResource,
  synchronizeStatistics,
} from "./statistics";

vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
}));
vi.mock("@lumoralingo/i18n", async (original) => ({
  ...(await original<typeof import("@lumoralingo/i18n")>()),
  resolveTimeZone: () => "Pacific/Kiritimati",
}));

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiPost).mockReset();
  vi.mocked(apiPut).mockReset();
});
const origin = "https://statistics-foreground.test";
const scopeA = createCacheScope(origin, "account-a");
const scopeB = createCacheScope(origin, "account-b");
const zone = "Pacific/Kiritimati";
const oldZone = "America/Los_Angeles";
const asOf = "2026-10-05T12:00:00Z";
const day = "2026-10-06";
const ids = [
  "00000000-0000-4000-8000-000000000001",
  "00000000-0000-4000-8000-000000000002",
  "00000000-0000-4000-8000-000000000003",
];
const pendingId = `statistics:pending:${zone}`;
const activeId = `statistics:active:${zone}`;
function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function snapshot(id = ids[0], timezone = zone, paged = false) {
  const end = timezone === oldZone ? "2026-10-05" : day;
  const reading = paged ? 250 : 7;
  const podcast = paged ? 205 : 0;
  const daily = Array.from({ length: paged ? 368 : 1 }, (_, index) => {
    const date = new Date(`${end}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() - (paged ? 367 - index : 0));
    return projectDailyActivity({
      date: date.toISOString().slice(0, 10),
      ...(index === (paged ? 367 : 0)
        ? { reading, podcast, podcast_normal: podcast }
        : {}),
    });
  });
  return {
    snapshot_id: id,
    as_of: asOf,
    timezone,
    units: "seconds-review-milliseconds",
    week_start: "monday",
    content_date_semantics: "recorded-local-date",
    event_date_semantics: "requested-timezone",
    coverage_start: daily[0].date,
    coverage_end: end,
    daily,
    feed_rows: paged ? 205 : 0,
    receipt_rows: 0,
    included_event_ids: [] as string[],
    candidate_event_count: 0,
    windows: [30, 84, 365].map((days) => {
      const start = new Date(Date.parse(asOf) - days * 86400000)
        .toISOString()
        .slice(0, 10);
      return {
        days,
        start_inclusive: start,
        end_inclusive: end,
        feed_start_inclusive: start,
        boundary_through: start,
        boundary_days: [],
        sentence_review_ms: 0,
        article_review_ms: 0,
        totals: {
          study_time: {
            total_seconds: reading + podcast,
            total_minutes: 0,
            breakdown: { reading, podcast, review: 0 },
          },
          reading_stats: { total_words: 0, articles_count: 0 },
        },
      };
    }),
  };
}
const resource = (timezone = zone) =>
  statisticsLocalResource({
    timezone,
    days: 30,
    granularity: "day",
    dateKey: timezone === oldZone ? "2026-10-05" : day,
  });
async function finish(context: LocalReadContext, timezone = zone) {
  while (await synchronizeStatistics(context, timezone)) {
    /* Seed only a previous active snapshot. */
  }
}
function page(path: string, id = ids[1]) {
  const url = new URL(path, origin);
  const offset = Number(url.searchParams.get("offset"));
  expect(url.searchParams.get("limit")).toBe("200");
  if (url.pathname.endsWith("/feeds"))
    return {
      snapshot_id: id,
      rows: Array.from({ length: Math.min(200, 205 - offset) }, (_, index) => ({
        date: day,
        feed_id: offset + index + 1,
        title: `Feed ${offset + index + 1}`,
        image_url: null,
        normal_seconds: 1,
        intensive_seconds: 0,
      })),
      next_offset: offset === 0 ? 200 : null,
    };
  expect(url.pathname.endsWith("/receipts")).toBe(true);
  return {
    snapshot_id: id,
    event_ids: Array.from(
      { length: Math.min(200, 251 - offset) },
      (_, index) =>
        offset + index === 250 ? "event:zero" : `event:${offset + index}`,
    ),
    next_offset: offset === 0 ? 200 : null,
  };
}
const event = (id: string, seconds = 1, delivered = false) =>
  activityRecord({
    delivered,
    request: {
      event_id: id,
      source_type: "epub",
      source_id: "book:unit",
      mode: "reading",
      local_date: day,
      active_seconds_delta: seconds,
    },
  });
function serve(next = snapshot(ids[1], zone, true)) {
  vi.mocked(apiPost).mockImplementation(async (_path, body) => {
    const candidates = (body as { candidate_event_ids: string[] })
      .candidate_event_ids;
    return {
      ...next,
      candidate_event_count: candidates.length,
      included_event_ids: candidates.filter(
        (id) => id !== "event:zero-unincluded",
      ),
    } as never;
  });
  vi.mocked(apiGet).mockImplementation(async (path, init) => {
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    return page(String(path), next.snapshot_id) as never;
  });
}

// Actual file-backed SQLite and the product IndexedDB adapter. All database
// scheduling uses real clocks. Each restart closes the actual connection.
async function fixture(adapter: "sqlite" | "indexeddb") {
  vi.spyOn(Date, "now").mockReturnValue(Date.parse(asOf));
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  const directory =
    adapter === "sqlite"
      ? mkdtempSync(join(tmpdir(), "statistics-foreground-"))
      : undefined;
  if (directory)
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const factory = new IDBFactory();
  const connections: IDBDatabase[] = [];
  const open = factory.open.bind(factory);
  vi.spyOn(factory, "open").mockImplementation((name, version) => {
    const request = open(name, version);
    request.addEventListener("success", () => connections.push(request.result));
    return request;
  });
  let runtime: LocalDataRuntime;
  let storage: LocalDataStorage;
  let close = () => {};
  let beforeCommit: (() => Promise<void>) | undefined;
  async function reopen() {
    runtime?.dispose();
    close();
    if (directory) {
      const database = new DatabaseSync(join(directory, "client-data.sqlite"));
      database.exec("PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL;");
      const sql: CacheSqlConnection = {
        async run(query, values = []) {
          database.prepare(query).run(...values);
        },
        async all<T>(query: string, values = []) {
          return database.prepare(query).all(...values) as T[];
        },
      };
      let tail: Promise<unknown> = Promise.resolve();
      const serial = <T>(work: () => Promise<T>) => {
        const next = tail.catch(() => undefined).then(work);
        tail = next;
        return next;
      };
      storage = await createSqliteLocalDataStorage({
        run: (query, values) => serial(() => sql.run(query, values)),
        all: <T>(
          query: string,
          values?: Parameters<CacheSqlConnection["all"]>[1],
        ) => serial(() => sql.all<T>(query, values)),
        transaction: (work) =>
          serial(async () => {
            database.exec("BEGIN IMMEDIATE");
            try {
              const result = await work(sql);
              const barrier = beforeCommit;
              beforeCommit = undefined;
              await barrier?.();
              database.exec("COMMIT");
              return result;
            } catch (error) {
              database.exec("ROLLBACK");
              throw error;
            }
          }),
      });
      expect(database.prepare("PRAGMA synchronous").get()).toMatchObject({
        synchronous: 2,
      });
      expect(database.prepare("PRAGMA integrity_check").get()).toMatchObject({
        integrity_check: "ok",
      });
      let closed = false;
      close = () => {
        if (!closed) {
          closed = true;
          database.close();
        }
      };
    } else {
      storage = await createIndexedDbLocalDataStorage(factory);
      const database = connections.at(-1)!;
      close = () => database.close();
    }
    cleanup.push(close);
    runtime = new LocalDataRuntime(async () => storage);
    vi.spyOn(runtime, "wake").mockImplementation(() => undefined);
    runtime.setScope(scopeA);
    await runtime.context();
    const owner = runtime;
    cleanup.push(() => owner.dispose());
  }
  await reopen();
  return {
    get runtime() {
      return runtime;
    },
    get storage() {
      return storage;
    },
    reopen,
    holdTransaction(barrier: () => Promise<void>) {
      beforeCommit = barrier;
    },
  };
}

for (const adapter of ["sqlite", "indexeddb"] as const)
  describe(`foreground statistics on ${adapter}`, () => {
    it("one foreground call publishes a new timezone with all >200 daily/feed/inclusion rows and survives offline reopen", async () => {
      const f = await fixture(adapter);
      const context = await f.runtime.context();
      vi.mocked(apiPost).mockResolvedValue(snapshot(ids[0], oldZone));
      await finish(context, oldZone);
      expect((await resource().read(context)).complete).toBe(false);
      for (let offset = 0; offset < 250; offset += 200)
        await context.commit({
          origin: "local",
          upserts: Array.from(
            { length: Math.min(200, 250 - offset) },
            (_, index) => event(`event:${offset + index}`, 1, index % 2 === 0),
          ),
        });
      await context.commit({
        origin: "local",
        upserts: [
          event("event:zero", 0),
          event("event:zero-unincluded", 0, true),
        ],
      });
      serve();
      const commits = vi.spyOn(context, "commit");
      await resource().synchronize({ ...context, refreshRequested: true });
      expect(await context.checkpoint(activeId)).toMatchObject({
        snapshot: ids[1],
        coverage: "complete",
      });
      expect(await context.checkpoint(pendingId)).toMatchObject({
        snapshot: ids[1],
        coverage: "complete",
        cursor: { id: ids[1], dailyOffset: 368, offset: 205, receipts: 251 },
      });
      expect(
        commits.mock.calls.every(
          ([batch]) => (batch.upserts?.length ?? 0) <= 200,
        ),
      ).toBe(true);
      expect(
        vi
          .mocked(apiGet)
          .mock.calls.map(([path]) => String(path).split(ids[1])[1]),
      ).toEqual(["/feeds?offset=0&limit=200", "/feeds?offset=200&limit=200"]);
      const read = await resource().read(context);
      expect(read).toMatchObject({
        complete: true,
        data: {
          asOf,
          totals: {
            study_time: {
              total_seconds: 455,
              breakdown: { reading: 250, podcast: 205 },
            },
          },
        },
      });
      expect(
        read.data?.detail.daily.find((row) => row.date === day),
      ).toMatchObject({ reading: 250, podcast: 205, total: 455 });
      expect(read.data?.detail.podcast_channels).toHaveLength(10);
      expect(
        read.data?.detail.podcast_channels.every(
          (feed) => feed.total_seconds === 1,
        ),
      ).toBe(true);
      // Exact inclusion adds ZERO overlay, regardless of transport delivery status.
      await context.commit({
        origin: "local",
        upserts: [event("event:unincluded-delivered", 1, true)],
      });
      expect(
        (await resource().read(context)).data?.totals.study_time.total_seconds,
      ).toBe(456);
      await f.reopen();
      f.runtime.setAvailable(false);
      vi.mocked(apiGet).mockRejectedValue(new TypeError("offline"));
      vi.mocked(apiPost).mockRejectedValue(new TypeError("offline"));
      const restored = await resource().read(await f.runtime.context());
      expect(restored).toMatchObject({
        complete: true,
        data: { asOf, totals: { study_time: { total_seconds: 456 } } },
      });
      expect(
        (await resource(oldZone).read(await f.runtime.context())).data?.totals
          .study_time.total_seconds,
      ).toBe(7);
      expect(
        (
          await readLocalWindow(
            await f.runtime.context(),
            { collection: "statistics-feeds", parent: ids[1] },
            205,
          )
        ).records,
      ).toHaveLength(205);
      expect(vi.mocked(apiGet)).toHaveBeenCalledTimes(2);
      expect(vi.mocked(apiPost)).toHaveBeenCalledTimes(2);
    });

    it("interruption retains the previous active snapshot and resumes its original pending checkpoint after reopen", async () => {
      const f = await fixture(adapter);
      let context = await f.runtime.context();
      vi.mocked(apiPost).mockResolvedValue(snapshot());
      await finish(context);
      serve();
      vi.mocked(apiGet).mockImplementation(async (path) => {
        if (String(path).endsWith("/feeds?offset=200&limit=200"))
          throw new ApiError(503, "unavailable");
        return page(String(path)) as never;
      });
      await expect(
        f.runtime.synchronize(resource(), true),
      ).rejects.toMatchObject({ status: 503 });
      expect(f.runtime.refreshState(activeId)).toBe("failed");
      const pending = await context.checkpoint(pendingId);
      expect(pending).toMatchObject({
        coverage: "partial",
        snapshot: ids[1],
        cursor: { id: ids[1], dailyOffset: 368, offset: 200, receipts: 0 },
      });
      expect(
        (await resource().read(context)).data?.totals.study_time.total_seconds,
      ).toBe(7);
      await f.reopen();
      context = await f.runtime.context();
      expect(await context.checkpoint(pendingId)).toEqual(pending);
      vi.mocked(apiPost).mockClear();
      vi.mocked(apiGet)
        .mockClear()
        .mockImplementation(async (path) => page(String(path)) as never);
      await f.runtime.synchronize(resource(), true);
      expect(vi.mocked(apiPost)).not.toHaveBeenCalled();
      expect(vi.mocked(apiGet).mock.calls.map(([path]) => path)).toEqual([
        `/api/performance/snapshots/${ids[1]}/feeds?offset=200&limit=200`,
      ]);
      expect(
        (await resource().read(context)).data?.totals.study_time.total_seconds,
      ).toBe(455);
    });

    it("retirement A-B-A rejects an abort-ignoring late metadata body without publication", async () => {
      const f = await fixture(adapter);
      vi.mocked(apiPost).mockResolvedValue(snapshot());
      await finish(await f.runtime.context());
      const original = await (await f.runtime.context()).checkpoint(pendingId);
      const entered = deferred();
      const body = deferred<ReturnType<typeof snapshot>>();
      let signal!: AbortSignal;
      vi.mocked(apiPost).mockImplementation((_path, _input, init) => {
        signal = init!.signal!;
        entered.resolve();
        return body.promise as never;
      });
      const attempt = resource()
        .synchronize({ ...(await f.runtime.context()), refreshRequested: true })
        .then(
          () => "complete",
          (error: unknown) => error,
        );
      await entered.promise;
      f.runtime.setScope(scopeB);
      await f.runtime.context();
      f.runtime.setScope(scopeA);
      const current = await f.runtime.context();
      expect(signal.aborted).toBe(true);
      expect(await attempt).toMatchObject({ name: "AbortError" });
      body.resolve(snapshot(ids[1], zone, true));
      await body.promise;
      expect(await current.checkpoint(pendingId)).toEqual(original);
      expect(await current.checkpoint(activeId)).toMatchObject({
        snapshot: ids[0],
      });
      expect(
        (
          await current.query({
            collection: "resource-snapshots",
            ids: [`statistics:metadata:${ids[1]}`],
            limit: 1,
          })
        ).records,
      ).toHaveLength(0);
      serve();
      await f.runtime.synchronize(resource(), true);
      expect(await current.checkpoint(activeId)).toMatchObject({
        snapshot: ids[1],
      });
    });

    it("a real foreground request timeout preserves the previous active snapshot and ignores a late feed body", async () => {
      const f = await fixture(adapter);
      const context = await f.runtime.context();
      vi.mocked(apiPost).mockResolvedValue(snapshot());
      await finish(context);
      serve();
      const entered = deferred();
      const body = deferred<ReturnType<typeof page>>();
      let signal!: AbortSignal;
      vi.mocked(apiGet).mockImplementation((_path, init) => {
        signal = init!.signal!;
        entered.resolve();
        return body.promise as never;
      });
      const attempt = f.runtime.synchronize(resource(), true).then(
        () => "complete",
        (error: unknown) => error,
      );
      await entered.promise;
      const original = await context.checkpoint(pendingId);
      expect(original).toMatchObject({
        coverage: "partial",
        snapshot: ids[1],
        cursor: { dailyOffset: 368, offset: 0, receipts: 0 },
      });
      // Real 15s remote deadline: neither SQLite nor IDB scheduling is virtualized.
      expect(await attempt).toBeInstanceOf(RequestTimeoutError);
      expect(f.runtime.refreshState(activeId)).toBe("failed");
      expect(signal.aborted).toBe(true);
      expect(context.signal.aborted).toBe(false);
      body.resolve(
        page(`/api/performance/snapshots/${ids[1]}/feeds?offset=0&limit=200`),
      );
      await body.promise;
      expect(await context.checkpoint(pendingId)).toEqual(original);
      expect(
        (await resource().read(context)).data?.totals.study_time.total_seconds,
      ).toBe(7);
      expect(
        (
          await context.query({
            collection: "statistics-feeds",
            parent: ids[1],
            limit: 200,
          })
        ).records,
      ).toHaveLength(0);
      await f.reopen();
      const reopened = await f.runtime.context();
      expect(await reopened.checkpoint(pendingId)).toEqual(original);
      expect(
        (await resource().read(reopened)).data?.totals.study_time.total_seconds,
      ).toBe(7);
      vi.mocked(apiPost).mockClear();
      serve();
      await f.runtime.synchronize(resource(), true);
      expect(vi.mocked(apiPost)).not.toHaveBeenCalled();
      expect(await reopened.checkpoint(activeId)).toMatchObject({
        snapshot: ids[1],
      });
    }, 25_000);

    it.each(["feeds"])(
      "invalid %s page cannot publish a completed snapshot",
      async (phase) => {
        const f = await fixture(adapter);
        const context = await f.runtime.context();
        vi.mocked(apiPost).mockResolvedValue(snapshot());
        await finish(context);
        serve();
        vi.mocked(apiGet).mockImplementation(async (path) => {
          const response = page(String(path));
          return {
            ...response,
            ...(String(path).includes(`/${phase}?`) ? { next_offset: 1 } : {}),
          } as never;
        });
        await expect(
          resource().synchronize({ ...context, refreshRequested: true }),
        ).rejects.toMatchObject({
          code: "invalid-data",
        });
        expect(await context.checkpoint(activeId)).toMatchObject({
          snapshot: ids[0],
        });
        expect(await context.checkpoint(pendingId)).toMatchObject({
          coverage: "partial",
          snapshot: ids[1],
          cursor: { receipts: 0, offset: phase === "feeds" ? 0 : 205 },
        });
      },
    );

    it("a foreground call sharing a background page completes publication instead of returning a missing report", async () => {
      const f = await fixture(adapter);
      const recipes = new Map<string, PreparationRecipe>();
      const register = f.runtime.registerRecipe.bind(f.runtime);
      vi.spyOn(f.runtime, "registerRecipe").mockImplementation((recipe) => {
        recipes.set(recipe.id, recipe);
        return register(recipe);
      });
      cleanup.push(registerStatisticsPreparation(f.runtime));
      const context = await f.runtime.context();
      const entered = deferred();
      const response = deferred<ReturnType<typeof snapshot>>();
      serve();
      vi.mocked(apiPost).mockImplementation(() => {
        entered.resolve();
        return response.promise as never;
      });
      const background = recipes.get("statistics:history")!.run(context);
      await entered.promise;
      const foreground = [
        f.runtime.synchronize(resource()),
        f.runtime.synchronize(resource()),
      ];
      response.resolve(snapshot(ids[1], zone, true));
      await Promise.all([background, ...foreground]);
      expect(vi.mocked(apiPost)).toHaveBeenCalledTimes(1);
      expect(await context.checkpoint(activeId)).toMatchObject({
        snapshot: ids[1],
        coverage: "complete",
      });
      expect((await resource().read(context)).data).toBeDefined();
    });

    it("foreground resumes an idle unfinished background snapshot without posting another snapshot", async () => {
      const f = await fixture(adapter);
      const recipes = new Map<string, PreparationRecipe>();
      const register = f.runtime.registerRecipe.bind(f.runtime);
      vi.spyOn(f.runtime, "registerRecipe").mockImplementation((recipe) => {
        recipes.set(recipe.id, recipe);
        return register(recipe);
      });
      cleanup.push(registerStatisticsPreparation(f.runtime));
      const context = await f.runtime.context();
      serve();
      await recipes.get("statistics:history")!.run(context);
      expect(await context.checkpoint(activeId)).toBeNull();
      await f.runtime.synchronize(resource());
      expect(vi.mocked(apiPost)).toHaveBeenCalledTimes(1);
      expect(await context.checkpoint(activeId)).toMatchObject({
        snapshot: ids[1],
        coverage: "complete",
      });
      expect((await resource().read(context)).data).toBeDefined();
    });

    it("sharing the background publication step does not create another snapshot", async () => {
      const f = await fixture(adapter);
      const recipes = new Map<string, PreparationRecipe>();
      const register = f.runtime.registerRecipe.bind(f.runtime);
      vi.spyOn(f.runtime, "registerRecipe").mockImplementation((recipe) => {
        recipes.set(recipe.id, recipe);
        return register(recipe);
      });
      cleanup.push(registerStatisticsPreparation(f.runtime));
      const context = await f.runtime.context();
      serve();
      const recipe = recipes.get("statistics:history")!;
      for (let i = 0; i < 5; i++) expect(await recipe.run(context)).toBe(true);
      const entered = deferred();
      const release = deferred();
      const apply = f.storage.apply.bind(f.storage);
      vi.spyOn(f.storage, "apply").mockImplementation(async (...args) => {
        if (args[2].checkpoint?.id === activeId) {
          entered.resolve();
          await release.promise;
        }
        return apply(...args);
      });
      const background = recipe.run(context);
      await entered.promise;
      const foreground = f.runtime.synchronize(resource());
      release.resolve();
      await Promise.all([background, foreground]);
      expect(vi.mocked(apiPost)).toHaveBeenCalledTimes(1);
      expect(await context.checkpoint(activeId)).toMatchObject({
        snapshot: ids[1],
      });
    });

    it.each([403, 410, "timeout"] as const)(
      "does not continue a shared background %s failure",
      async (status) => {
        const f = await fixture(adapter);
        const recipes = new Map<string, PreparationRecipe>();
        const register = f.runtime.registerRecipe.bind(f.runtime);
        vi.spyOn(f.runtime, "registerRecipe").mockImplementation((recipe) => {
          recipes.set(recipe.id, recipe);
          return register(recipe);
        });
        cleanup.push(registerStatisticsPreparation(f.runtime));
        const context = await f.runtime.context();
        const entered = deferred();
        const release = deferred();
        const failure =
          status === "timeout"
            ? new RequestTimeoutError()
            : new ApiError(status, "private upstream");
        vi.mocked(apiPost).mockImplementation(() => {
          entered.resolve();
          return release.promise.then(() => {
            throw failure;
          }) as never;
        });
        const background = recipes.get("statistics:history")!.run(context);
        await entered.promise;
        const foreground = f.runtime.synchronize(resource());
        const settled = Promise.allSettled([background, foreground]);
        release.resolve();
        expect(await settled).toEqual([
          { status: "rejected", reason: failure },
          { status: "rejected", reason: failure },
        ]);
        expect(vi.mocked(apiPost)).toHaveBeenCalledTimes(1);
        expect(vi.mocked(apiGet)).not.toHaveBeenCalled();
        expect(await context.checkpoint(activeId)).toBeNull();
      },
    );

    it("fences continuation through account ABA during asynchronous completion validation", async () => {
      const f = await fixture(adapter);
      const recipes = new Map<string, PreparationRecipe>();
      const register = f.runtime.registerRecipe.bind(f.runtime);
      vi.spyOn(f.runtime, "registerRecipe").mockImplementation((recipe) => {
        recipes.set(recipe.id, recipe);
        return register(recipe);
      });
      cleanup.push(registerStatisticsPreparation(f.runtime));
      serve();
      await recipes.get("statistics:history")!.run(await f.runtime.context());
      const entered = deferred();
      const release = deferred<boolean>();
      const foreground = f.runtime.synchronize({
        ...resource(),
        isSynchronizationComplete: () => {
          entered.resolve();
          return release.promise;
        },
      });
      await entered.promise;
      const obsolete = expect(foreground).rejects.toMatchObject({
        code: "retired",
      });
      f.runtime.setScope(scopeB);
      await f.runtime.context();
      f.runtime.setScope(scopeA);
      await f.runtime.context();
      release.resolve(false);
      await obsolete;
      expect(vi.mocked(apiPost)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(apiGet)).not.toHaveBeenCalled();
    });

    it("does not turn a failure during completion validation into an automatic retry", async () => {
      const f = await fixture(adapter);
      const recipes = new Map<string, PreparationRecipe>();
      const register = f.runtime.registerRecipe.bind(f.runtime);
      vi.spyOn(f.runtime, "registerRecipe").mockImplementation((recipe) => {
        recipes.set(recipe.id, recipe);
        return register(recipe);
      });
      cleanup.push(registerStatisticsPreparation(f.runtime));
      const context = await f.runtime.context();
      serve();
      const recipe = recipes.get("statistics:history")!;
      for (let i = 0; i < 3; i++) await recipe.run(context);
      const entered = deferred();
      const release = deferred<boolean>();
      const foreground = f.runtime.synchronize({
        ...resource(),
        isSynchronizationComplete: () => {
          entered.resolve();
          return release.promise;
        },
      });
      await entered.promise;
      vi.mocked(apiGet).mockRejectedValue(
        new ApiError(503, "private unavailable"),
      );
      await expect(recipe.run(context)).rejects.toMatchObject({ status: 503 });
      const failed = expect(foreground).rejects.toMatchObject({
        code: "unavailable",
      });
      release.resolve(false);
      await failed;
      expect(vi.mocked(apiGet)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(apiPost)).toHaveBeenCalledTimes(1);
      expect(await context.checkpoint(activeId)).toBeNull();
    });

    it("background history still commits exactly one bounded page per turn", async () => {
      const f = await fixture(adapter);
      const recipes = new Map<string, PreparationRecipe>();
      const register = f.runtime.registerRecipe.bind(f.runtime);
      vi.spyOn(f.runtime, "registerRecipe").mockImplementation((recipe) => {
        recipes.set(recipe.id, recipe);
        return register(recipe);
      });
      cleanup.push(registerStatisticsPreparation(f.runtime));
      const context = await f.runtime.context();
      serve();
      const recipe = recipes.get("statistics:history")!;
      expect(await recipe.run(context)).toBe(true);
      expect(await context.checkpoint(pendingId)).toMatchObject({
        coverage: "partial",
        cursor: { dailyOffset: 0, offset: 0, receipts: 0 },
      });
      expect(await context.checkpoint(activeId)).toBeNull();
      expect(vi.mocked(apiGet)).not.toHaveBeenCalled();
      expect(await recipe.run(context)).toBe(true);
      expect(await context.checkpoint(pendingId)).toMatchObject({
        cursor: { dailyOffset: 200, offset: 0, receipts: 0 },
      });
      expect(await context.checkpoint(activeId)).toBeNull();
      expect(await recipe.run(context)).toBe(true);
      expect(await context.checkpoint(pendingId)).toMatchObject({
        cursor: { dailyOffset: 368, offset: 0, receipts: 0 },
      });
      expect(await recipe.run(context)).toBe(true);
      expect(await context.checkpoint(pendingId)).toMatchObject({
        cursor: { offset: 200, receipts: 0 },
      });
      expect(vi.mocked(apiGet)).toHaveBeenCalledTimes(1);
      expect(await context.checkpoint(activeId)).toBeNull();
    });

    it("retries an activity conflict after reopen without imposing expiry backoff", async () => {
      const f = await fixture(adapter);
      const context = await f.runtime.context();
      const history = () => {
        let history!: PreparationRecipe;
        const register = f.runtime.registerRecipe.bind(f.runtime);
        vi.spyOn(f.runtime, "registerRecipe").mockImplementation((recipe) => {
          if (recipe.id === "statistics:history") history = recipe;
          return register(recipe);
        });
        cleanup.push(registerStatisticsPreparation(f.runtime));
        return history;
      };
      serve(snapshot(ids[1]));
      const recipe = history();
      expect(await recipe.run(context)).toBe(true);
      await context.commit({
        origin: "local",
        upserts: [event("event:between-pages", 3)],
      });
      await expect(recipe.run(context)).rejects.toMatchObject({
        code: "conflict",
      });

      await f.reopen();
      const reopened = await f.runtime.context();
      serve(candidateSnapshot(ids[2], 10, ["event:between-pages"], 1));
      const resumed = history();
      const admission = await resource().isSynchronizationComplete!(
        reopened,
      ).catch((error: unknown) => error);
      expect(await resumed.run(reopened)).toBe(true);
      expect(admission).toBe(false);
      for (let turn = 0; turn < 3; turn++) await resumed.run(reopened);
      expect(apiPost).toHaveBeenCalledTimes(2);
      expect(apiGet).not.toHaveBeenCalled();
      expect(await reopened.checkpoint(activeId)).toMatchObject({
        snapshot: ids[2],
      });
      expect(
        (await resource().read(reopened)).data?.totals.study_time.total_seconds,
      ).toBe(10);
    });

    it("backs off expired background acquisition across restart while preserving the active report", async () => {
      const f = await fixture(adapter);
      const context = await f.runtime.context();
      vi.mocked(apiPost).mockResolvedValue(snapshot());
      await finish(context);
      const startedAt = Date.now() + 30 * 60_000;
      vi.mocked(Date.now).mockReturnValue(startedAt);
      vi.mocked(apiPost)
        .mockClear()
        .mockResolvedValueOnce({ ...snapshot(ids[1]), feed_rows: 1 })
        .mockResolvedValueOnce({
          ...snapshot(ids[2]),
          candidate_event_count: 1,
        });
      vi.mocked(apiGet).mockRejectedValueOnce(new ApiError(410, "expired"));
      const history = () => {
        let history!: PreparationRecipe;
        const register = f.runtime.registerRecipe.bind(f.runtime);
        vi.spyOn(f.runtime, "registerRecipe").mockImplementation((recipe) => {
          if (recipe.id === "statistics:history") history = recipe;
          return register(recipe);
        });
        cleanup.push(registerStatisticsPreparation(f.runtime));
        return history;
      };
      const recipe = history();
      expect(await recipe.run(context)).toBe(true);
      expect(await recipe.run(context)).toBe(true);
      const retryAt = startedAt + 30 * 60_000;
      expect(await recipe.run(context)).toEqual({ nextRunAt: retryAt });
      expect(await context.checkpoint(pendingId)).toMatchObject({
        coverage: "complete",
        snapshot: null,
        synchronizedAt: startedAt,
      });
      await context.commit({
        origin: "local",
        upserts: [event("event:later", 3)],
      });
      vi.mocked(Date.now).mockReturnValue(startedAt + 1_000);
      expect(await recipe.run(context)).toEqual({ nextRunAt: retryAt });
      expect(apiPost).toHaveBeenCalledTimes(1);
      expect(apiGet).toHaveBeenCalledTimes(1);
      expect(
        (await resource().read(context)).data?.totals.study_time.total_seconds,
      ).toBe(10);

      await f.reopen();
      const reopened = await f.runtime.context();
      const resumed = history();
      vi.mocked(Date.now).mockReturnValue(retryAt - 1);
      expect(await resumed.run(reopened)).toEqual({ nextRunAt: retryAt });
      expect(apiPost).toHaveBeenCalledTimes(1);
      expect(await reopened.checkpoint(activeId)).toMatchObject({
        snapshot: ids[0],
      });
      vi.mocked(Date.now).mockReturnValue(retryAt);
      expect(await resumed.run(reopened)).toBe(true);
      expect(apiPost).toHaveBeenCalledTimes(2);
      expect(await resumed.run(reopened)).toBe(true);
      await resumed.run(reopened);
      expect(await reopened.checkpoint(activeId)).toMatchObject({
        snapshot: ids[2],
      });
    });

    it("one explicit refresh replaces an expired partial acquisition and coalesces all report windows", async () => {
      const f = await fixture(adapter);
      const context = await f.runtime.context();
      vi.mocked(apiPost).mockResolvedValue(snapshot());
      await finish(context);
      vi.mocked(apiPost).mockResolvedValue({
        ...snapshot(ids[1]),
        feed_rows: 1,
      });
      await synchronizeStatistics(context, zone);
      await synchronizeStatistics(context, zone);
      vi.mocked(apiPost).mockClear().mockResolvedValue(snapshot(ids[2]));
      vi.mocked(apiGet).mockRejectedValueOnce(new ApiError(410, "expired"));
      await Promise.all(
        [30, 84, 365].map((days) =>
          f.runtime.synchronize(
            statisticsLocalResource({
              timezone: zone,
              dateKey: day,
              days,
              granularity: "day",
            }),
            true,
          ),
        ),
      );
      expect(apiGet).toHaveBeenCalledTimes(1);
      expect(apiPost).toHaveBeenCalledTimes(1);
      expect(await context.checkpoint(activeId)).toMatchObject({
        snapshot: ids[2],
        coverage: "complete",
      });
      expect(
        (await resource().read(context)).data?.totals.study_time.total_seconds,
      ).toBe(7);
    });

    it("a repeatedly expired explicit refresh stops after one replacement and preserves the active report", async () => {
      const f = await fixture(adapter);
      const context = await f.runtime.context();
      vi.mocked(apiPost).mockResolvedValue(snapshot());
      await finish(context);
      vi.mocked(apiPost)
        .mockClear()
        .mockResolvedValueOnce({ ...snapshot(ids[1]), feed_rows: 1 })
        .mockResolvedValueOnce({ ...snapshot(ids[2]), feed_rows: 1 });
      vi.mocked(apiGet).mockRejectedValue(new ApiError(410, "expired"));
      await expect(
        f.runtime.synchronize(resource(), true),
      ).rejects.toMatchObject({ status: 410 });
      expect(apiPost).toHaveBeenCalledTimes(2);
      expect(apiGet).toHaveBeenCalledTimes(2);
      expect(await context.checkpoint(activeId)).toMatchObject({
        snapshot: ids[0],
      });
      await f.runtime.synchronize(resource());
      expect(apiPost).toHaveBeenCalledTimes(2);
      expect(
        (await resource().read(context)).data?.totals.study_time.total_seconds,
      ).toBe(7);
    });

    it("an explicit caller joining an expired background step starts only one fresh replacement", async () => {
      const f = await fixture(adapter);
      const context = await f.runtime.context();
      vi.mocked(apiPost).mockResolvedValue({
        ...snapshot(ids[1]),
        feed_rows: 1,
      });
      await synchronizeStatistics(context, zone);
      await synchronizeStatistics(context, zone);
      vi.mocked(apiPost).mockClear().mockResolvedValue(snapshot(ids[2]));
      vi.mocked(apiGet).mockRejectedValueOnce(new ApiError(410, "expired"));
      const entered = deferred(),
        release = deferred();
      const background = f.runtime.synchronize({
        ...resource(),
        isSynchronizationComplete: undefined,
        async synchronize(ctx) {
          await synchronizeStatistics(ctx, zone);
          entered.resolve();
          await release.promise;
        },
      });
      await entered.promise;
      const foreground = f.runtime.synchronize(resource(), true);
      release.resolve();
      await Promise.all([background, foreground]);
      expect(apiPost).toHaveBeenCalledTimes(1);
      expect(apiGet).toHaveBeenCalledTimes(1);
      expect(await context.checkpoint(activeId)).toMatchObject({
        snapshot: ids[2],
        coverage: "complete",
      });
    });

    it("repeated 410 stops each foreground attempt and only an explicit retry acquires a new snapshot", async () => {
      const f = await fixture(adapter);
      const context = await f.runtime.context();
      vi.mocked(apiPost).mockResolvedValue(snapshot());
      await finish(context);
      vi.mocked(apiPost).mockClear();
      for (let attempt = 1; attempt <= 2; attempt++) {
        // One remote page is sufficient to expire acquisition; large-history
        // pagination has its own regression and must not inflate this loop test.
        vi.mocked(apiPost).mockResolvedValue({
          ...snapshot(ids[attempt]),
          feed_rows: 1,
        });
        vi.mocked(apiGet).mockRejectedValue(new ApiError(410, "expired"));
        await expect(
          resource().synchronize({ ...context, refreshRequested: true }),
        ).rejects.toMatchObject({
          status: 410,
        });
        expect(vi.mocked(apiPost)).toHaveBeenCalledTimes(attempt + 1);
        expect(vi.mocked(apiGet)).toHaveBeenCalledTimes(attempt + 1);
        expect(await context.checkpoint(pendingId)).toMatchObject({
          coverage: "complete",
          snapshot: null,
          cursor: { expired: true },
        });
        expect(await context.checkpoint(activeId)).toMatchObject({
          snapshot: ids[0],
        });
        expect(
          (await resource().read(context)).data?.totals.study_time
            .total_seconds,
        ).toBe(7);
      }
      vi.mocked(apiPost).mockResolvedValue(snapshot(ids[1]));
      await resource().synchronize({ ...context, refreshRequested: true });
      expect(vi.mocked(apiPost)).toHaveBeenCalledTimes(4);
      expect(await context.checkpoint(activeId)).toMatchObject({
        snapshot: ids[1],
      });
    });
  });

it("an already-started SQL transaction stays owned and serial across retirement, without false rollback", async () => {
  const f = await fixture("sqlite");
  const context = await f.runtime.context();
  vi.mocked(apiPost).mockResolvedValue(snapshot());
  await finish(context);
  serve();
  const entered = deferred();
  const release = deferred();
  f.holdTransaction(async () => {
    entered.resolve();
    await release.promise;
  });
  let settled = false;
  const attempt = resource()
    .synchronize({ ...context, refreshRequested: true })
    .then(
      () => {
        settled = true;
        return "complete";
      },
      (error: unknown) => {
        settled = true;
        return error;
      },
    );
  await entered.promise; // Metadata and its checkpoint are inside BEGIN, before COMMIT.
  f.runtime.setScope(scopeB);
  let admitted = false;
  const switchAccount = f.runtime.context().then((ctx) => {
    admitted = true;
    return ctx;
  });
  await Promise.resolve();
  expect(context.signal.aborted).toBe(true);
  expect(settled).toBe(false);
  expect(admitted).toBe(false); // The next native transaction cannot overlap it.
  release.resolve();
  expect(await attempt).toMatchObject({ code: "retired" });
  await switchAccount;
  f.runtime.setScope(scopeA);
  const current = await f.runtime.context();
  expect(await current.checkpoint(activeId)).toMatchObject({
    snapshot: ids[0],
  });
  expect(await current.checkpoint(pendingId)).toMatchObject({
    coverage: "partial",
    snapshot: ids[1],
    cursor: { dailyOffset: 0 },
  });
  expect(
    (
      await current.query({
        collection: "resource-snapshots",
        ids: [`statistics:metadata:${ids[1]}`],
        limit: 1,
      })
    ).records,
  ).toHaveLength(1);
  await resource().synchronize(current);
  expect(await current.checkpoint(activeId)).toMatchObject({
    snapshot: ids[1],
  });
});

// Pure deadline/elapsed tests only: no native or IndexedDB scheduler is driven
// by a fake clock. The actual public Promise.race deadline is NOT mocked.
function candidateSnapshot(
  id: string,
  reading: number,
  included: string[],
  count: number,
) {
  const result = snapshot(id);
  result.daily[0].reading = reading;
  for (const window of result.windows) {
    window.totals.study_time.total_seconds = reading;
    window.totals.study_time.breakdown.reading = reading;
  }
  return {
    ...result,
    included_event_ids: included,
    candidate_event_count: count,
  };
}

for (const adapter of ["sqlite", "indexeddb"] as const)
  describe(`candidate statistics on ${adapter}`, () => {
    it("rejects an older publisher after a peer publishes a newer complete report", async () => {
      const f = await fixture(adapter);
      const context = await f.runtime.context();
      vi.mocked(apiPost).mockResolvedValueOnce(
        candidateSnapshot(ids[0], 7, [], 0),
      );
      await finish(context);
      vi.mocked(apiPost).mockResolvedValueOnce(
        candidateSnapshot(ids[1], 8, [], 0),
      );
      await synchronizeStatistics(context, zone); // reserve
      await synchronizeStatistics(context, zone); // daily
      const entered = deferred();
      const release = deferred();
      const apply = f.storage.apply.bind(f.storage);
      let held = false;
      vi.spyOn(f.storage, "apply").mockImplementation(async (...args) => {
        if (!held && args[2].checkpoint?.id === activeId) {
          held = true;
          entered.resolve();
          await release.promise;
        }
        return apply(...args);
      });
      const older = synchronizeStatistics(context, zone).catch(
        (error: unknown) => error,
      );
      await entered.promise;
      await finish(context); // peer completes the shared acquisition
      vi.mocked(apiPost).mockResolvedValueOnce(
        candidateSnapshot(ids[2], 9, [], 0),
      );
      await finish(context); // then publishes a newer acquisition
      const published = await context.checkpoint(activeId);
      release.resolve();
      expect(await older).toMatchObject({ code: "conflict" });
      expect(await context.checkpoint(activeId)).toEqual(published);
      expect(
        (await resource().read(context)).data?.totals.study_time.total_seconds,
      ).toBe(9);
    });

    it("retries a shared-storage activity race without stopping uploads and carries confirmations after reopen", async () => {
      const f = await fixture(adapter);
      const context = await f.runtime.context();
      await context.commit({
        origin: "local",
        upserts: [event("event:known", 7, true)],
      });
      const sends = vi.fn(async () => ({ status: "acknowledged" as const }));
      f.runtime.registerCommand({ id: "activity.record", execute: sends });
      const entered = deferred();
      const release = deferred();
      vi.mocked(apiPost)
        .mockImplementationOnce(async (_path, body) => {
          expect(body).toEqual({
            timezone: zone,
            candidate_event_ids: ["event:known"],
          });
          entered.resolve();
          await release.promise;
          return candidateSnapshot(ids[0], 7, ["event:known"], 1) as never;
        })
        .mockImplementationOnce(async (_path, body) => {
          expect(
            new Set(
              (body as { candidate_event_ids: string[] }).candidate_event_ids,
            ),
          ).toEqual(new Set(["event:known", "event:during"]));
          return candidateSnapshot(
            ids[1],
            10,
            ["event:known", "event:during"],
            2,
          ) as never;
        });
      const acquisition = f.runtime.synchronize(resource(), true);
      await entered.promise;
      // Write through storage, as another tab/process does, bypassing this runtime.
      await f.storage.apply(scopeA, await f.storage.generation(scopeA), {
        origin: "local",
        upserts: [event("event:during", 3)],
        operation: {
          id: "send:during",
          command: "activity.record",
          collection: "activity-events",
          entityId: "event:during",
          payload: {},
          basis: null,
        },
      });
      await f.runtime.flush();
      expect(sends).toHaveBeenCalledTimes(1);
      release.resolve();
      await acquisition;
      expect(
        (await resource().read(context)).data?.totals.study_time.total_seconds,
      ).toBe(10);
      await f.reopen();
      vi.mocked(apiPost).mockImplementationOnce(async (_path, body) => {
        expect(body).toEqual({ timezone: zone, candidate_event_ids: [] });
        return candidateSnapshot(ids[2], 10, [], 0) as never;
      });
      await f.runtime.synchronize(resource(), true);
      expect(
        (await resource().read(await f.runtime.context())).data?.totals
          .study_time.total_seconds,
      ).toBe(10);
      expect(apiGet).not.toHaveBeenCalled();
    });

    it("registers every offline candidate in bounded pages and freezes only its positive matches", async () => {
      const f = await fixture(adapter);
      const context = await f.runtime.context();
      for (let offset = 0; offset < 1001; offset += 200)
        await context.commit({
          origin: "local",
          upserts: Array.from(
            { length: Math.min(200, 1001 - offset) },
            (_, index) => event(`event:backlog:${offset + index}`, 1),
          ),
        });
      vi.mocked(apiPost).mockImplementation(async (path, body) => {
        if (path === "/api/performance/candidates") {
          expect((body as { event_ids: string[] }).event_ids).toHaveLength(
            1000,
          );
          return { candidate_set_id: ids[0], event_count: 1000 } as never;
        }
        expect(body).toEqual({
          timezone: zone,
          candidate_set_id: ids[0],
          candidate_event_count: 1001,
        });
        return {
          ...candidateSnapshot(ids[1], 7, [], 1001),
          included_event_ids: null,
          receipt_rows: 1,
        } as never;
      });
      vi.mocked(apiPut).mockImplementation(async (path, body) => {
        expect(path).toBe(`/api/performance/candidates/${ids[0]}`);
        expect(body).toMatchObject({ offset: 1000 });
        expect((body as { event_ids: string[] }).event_ids).toHaveLength(1);
        return { candidate_set_id: ids[0], event_count: 1001 } as never;
      });
      vi.mocked(apiGet).mockResolvedValue({
        snapshot_id: ids[1],
        event_ids: ["event:backlog:0"],
        next_offset: null,
      });
      await f.runtime.synchronize(resource(), true);
      expect(
        (await resource().read(context)).data?.totals.study_time.total_seconds,
      ).toBe(1007);
      expect(apiPut).toHaveBeenCalledTimes(1);
      expect(apiGet).toHaveBeenCalledTimes(1);
    });

    it("keeps the complete report and successful freshness on a failed refresh while writes continue", async () => {
      const f = await fixture(adapter);
      const context = await f.runtime.context();
      await context.commit({
        origin: "local",
        upserts: [event("event:known", 7, true)],
      });
      vi.mocked(apiPost).mockResolvedValueOnce(
        candidateSnapshot(ids[0], 7, ["event:known"], 1),
      );
      await f.runtime.synchronize(resource(), true);
      const published = await context.checkpoint(activeId);
      vi.mocked(apiPost).mockRejectedValueOnce(new Error("lost response"));
      await expect(f.runtime.synchronize(resource(), true)).rejects.toThrow(
        "lost response",
      );
      expect(await context.checkpoint(activeId)).toEqual(published);
      await context.commit({
        origin: "local",
        upserts: [event("event:late", 3)],
      });
      expect(
        (await resource().read(context)).data?.totals.study_time.total_seconds,
      ).toBe(10);
      vi.mocked(apiPost).mockResolvedValueOnce(
        candidateSnapshot(ids[1], 10, ["event:late"], 1),
      );
      await f.runtime.synchronize(resource(), true);
      expect(
        (await resource().read(context)).data?.totals.study_time.total_seconds,
      ).toBe(10);
    });

    it("uses durable successful freshness across focus checks, mutation hints and restart", async () => {
      const f = await fixture(adapter);
      vi.mocked(apiPost).mockResolvedValue(candidateSnapshot(ids[0], 7, [], 0));
      await f.runtime.synchronize(resource());
      const time = Date.parse(asOf);
      for (const elapsed of [60_000, 120_000, 299_999]) {
        vi.mocked(Date.now).mockReturnValue(time + elapsed);
        await requestStatisticsRefresh(f.runtime, scopeA);
        await f.runtime.synchronize(resource());
      }
      expect(apiPost).toHaveBeenCalledTimes(1);
      await f.reopen();
      await f.runtime.synchronize(resource());
      expect(apiPost).toHaveBeenCalledTimes(1);
      vi.mocked(Date.now).mockReturnValue(time + 300_001);
      vi.mocked(apiPost).mockResolvedValue(candidateSnapshot(ids[1], 8, [], 0));
      await f.runtime.synchronize(resource());
      expect(apiPost).toHaveBeenCalledTimes(2);
      await f.runtime.synchronize(resource(), true);
      expect(apiPost).toHaveBeenCalledTimes(3);
    });
  });
function pureContext() {
  const checkpoints = new Map<string, LocalCheckpoint>();
  const records = new Map<string, LocalRecord>();
  const commits: LocalBatch[] = [];
  const context: LocalReadContext = {
    scope: scopeA,
    signal: new AbortController().signal,
    async checkpoint(id) {
      return checkpoints.get(id) ?? null;
    },
    async query(query) {
      return {
        records: [...records.values()]
          .filter(
            (row) =>
              row.collection === query.collection &&
              (!query.ids || query.ids.includes(row.id)),
          )
          .slice(0, query.limit),
        next: null,
      };
    },
    async commit(batch) {
      const saved = structuredClone(batch);
      commits.push(saved);
      for (const row of saved.upserts ?? [])
        records.set(`${row.collection}:${row.id}`, row);
      if (saved.checkpoint)
        checkpoints.set(saved.checkpoint.id, saved.checkpoint);
      return { status: "committed", sequence: commits.length, collections: [] };
    },
  };
  return { context, commits };
}

describe("pure statistics request deadlines and elapsed acquisition budget", () => {
  it.each(["metadata", "feeds"])(
    "bounds the whole %s body at 15s, preserving checkpoints and rejecting ignored-abort late publication",
    async (phase) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      vi.spyOn(performance, "now").mockReturnValue(0);
      const { context, commits } = pureContext();
      vi.mocked(apiPost).mockResolvedValue(snapshot());
      await finish(context);
      serve();
      if (phase !== "metadata") {
        await synchronizeStatistics(context, zone); // metadata
        await synchronizeStatistics(context, zone); // daily 200
        await synchronizeStatistics(context, zone); // daily 168
      }
      const original = structuredClone(await context.checkpoint(pendingId));
      const originalCommits = commits.length;
      const entered = deferred();
      const body = deferred<unknown>();
      let signal!: AbortSignal;
      if (phase === "metadata")
        vi.mocked(apiPost).mockImplementation((_path, _input, init) => {
          signal = init!.signal!;
          entered.resolve();
          return body.promise as never;
        });
      else
        vi.mocked(apiGet).mockImplementation((_path, init) => {
          signal = init!.signal!;
          entered.resolve();
          return body.promise as never;
        });
      let settled = false;
      const attempt = resource()
        .synchronize({ ...context, refreshRequested: true })
        .then(
          () => {
            settled = true;
            return "complete";
          },
          (error: unknown) => {
            settled = true;
            return error;
          },
        );
      await entered.promise;
      await vi.advanceTimersByTimeAsync(14_999);
      expect(settled).toBe(false);
      expect(signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await attempt).toBeInstanceOf(RequestTimeoutError);
      expect(signal.aborted).toBe(true);
      expect(context.signal.aborted).toBe(false);
      body.resolve(
        phase === "metadata"
          ? snapshot(ids[1], zone, true)
          : page(
              `/api/performance/snapshots/${ids[1]}/${phase}?offset=0&limit=200`,
            ),
      );
      await body.promise;
      await Promise.resolve();
      expect(commits).toHaveLength(originalCommits);
      expect(await context.checkpoint(pendingId)).toEqual(original);
      expect(await context.checkpoint(activeId)).toMatchObject({
        snapshot: ids[0],
      });
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("stops between completed pages at 30s with the original resumable daily cursor, not a silent page cap", async () => {
    let elapsed = 0;
    vi.spyOn(performance, "now").mockImplementation(() => elapsed);
    const { context, commits } = pureContext();
    vi.mocked(apiPost).mockResolvedValue(snapshot());
    await finish(context);
    const commit = context.commit;
    vi.spyOn(context, "commit").mockImplementation(async (batch) => {
      const result = await commit(batch);
      elapsed += 10_000;
      return result;
    });
    serve();
    await expect(resource().synchronize(context)).rejects.toBeInstanceOf(
      RequestTimeoutError,
    );
    expect(elapsed).toBe(30_000);
    expect(await context.checkpoint(activeId)).toMatchObject({
      snapshot: ids[0],
    });
    expect(await context.checkpoint(pendingId)).toMatchObject({
      coverage: "partial",
      snapshot: ids[1],
      cursor: { dailyOffset: 368, offset: 0, receipts: 0 },
    });
    expect(commits.slice(-3).map((batch) => batch.upserts?.length)).toEqual([
      1, 200, 168,
    ]);
    expect(vi.mocked(apiGet)).not.toHaveBeenCalled();
    vi.mocked(apiPost).mockClear();
    vi.mocked(context.commit).mockImplementation(commit);
    await resource().synchronize(context);
    expect(vi.mocked(apiPost)).not.toHaveBeenCalled();
    expect(await context.checkpoint(activeId)).toMatchObject({
      snapshot: ids[1],
    });
  });

  it("subtracts completed local checkpoint waits before starting a remote phase", async () => {
    let elapsed = 0;
    vi.spyOn(performance, "now").mockImplementation(() => elapsed);
    const { context, commits } = pureContext();
    vi.mocked(apiPost).mockResolvedValue(snapshot());
    await finish(context);
    const original = await context.checkpoint(pendingId);
    const count = commits.length;
    const checkpoint = context.checkpoint;
    vi.spyOn(context, "checkpoint").mockImplementation(async (id) => {
      const result = await checkpoint(id);
      if (id === pendingId) elapsed = 30_000;
      return result;
    });
    vi.mocked(apiPost).mockClear();
    await expect(resource().synchronize(context)).rejects.toBeInstanceOf(
      RequestTimeoutError,
    );
    expect(vi.mocked(apiPost)).not.toHaveBeenCalled();
    expect(commits).toHaveLength(count);
    expect(await context.checkpoint(pendingId)).toEqual(original);
    expect(await context.checkpoint(activeId)).toMatchObject({
      snapshot: ids[0],
    });
  });

  it("gives the next remote phase only its remaining 1s acquisition budget", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let elapsed = 0;
    vi.spyOn(performance, "now").mockImplementation(() => elapsed);
    const { context } = pureContext();
    serve();
    const commit = context.commit;
    vi.spyOn(context, "commit").mockImplementation(async (batch) => {
      const result = await commit(batch);
      elapsed =
        (batch.checkpoint?.cursor as { dailyOffset?: number } | undefined)
          ?.dailyOffset === 368
          ? 29_000
          : elapsed + 10_000;
      return result;
    });
    const entered = deferred();
    let signal!: AbortSignal;
    vi.mocked(apiGet).mockImplementation((_path, init) => {
      signal = init!.signal!;
      entered.resolve();
      return new Promise(() => {});
    });
    let settled = false;
    const attempt = resource()
      .synchronize(context)
      .then(
        () => {
          settled = true;
          return "complete";
        },
        (error: unknown) => {
          settled = true;
          return error;
        },
      );
    await entered.promise;
    await vi.advanceTimersByTimeAsync(999);
    expect(settled).toBe(false);
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await attempt).toBeInstanceOf(RequestTimeoutError);
    expect(signal.aborted).toBe(true);
    expect(await context.checkpoint(activeId)).toBeNull();
    expect(await context.checkpoint(pendingId)).toMatchObject({
      coverage: "partial",
      cursor: { dailyOffset: 368, offset: 0, receipts: 0 },
    });
  });
});

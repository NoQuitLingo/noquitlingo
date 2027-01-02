import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCacheScope } from "../clientCache/identity";
import {
  LOCAL_DATA_LIMITS,
  type LocalDataStorage,
  type LocalQuery,
} from "./contracts";
import { libraryPageLocalResource } from "./features/library";
import { createIndexedDbLocalDataStorage } from "./indexedDbStorage";
import { projectedRecord } from "./records";
import { LocalDataRuntime, readLocalResource } from "./runtime";
import { createLocalSqliteFixture } from "./testing/sqliteFixture";

const scopeA = createCacheScope("https://normalized-search.test", "Account-A");
const scopeB = createCacheScope("https://normalized-search.test", "Account-B");
const title = "Local First Two Chapters";
const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((dispose) => dispose());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function fixture(adapter: "sqlite" | "indexeddb") {
  let storage: LocalDataStorage;
  if (adapter === "sqlite") {
    const sql = await createLocalSqliteFixture();
    cleanup.push(sql.close);
    storage = sql.storage;
  } else {
    vi.stubGlobal("BroadcastChannel", undefined);
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    const factory = new IDBFactory();
    const open = factory.open.bind(factory);
    vi.spyOn(factory, "open").mockImplementation((name, version) => {
      const request = open(name, version);
      request.addEventListener("success", () => {
        const connection = request.result;
        cleanup.push(() => connection.close());
      });
      return request;
    });
    storage = await createIndexedDbLocalDataStorage(factory);
  }
  const runtime = new LocalDataRuntime(async () => storage);
  vi.spyOn(runtime, "wake").mockImplementation(() => undefined);
  runtime.setAvailable(false);
  cleanup.push(() => runtime.dispose());
  runtime.setScope(scopeA);
  return { storage, runtime, context: await runtime.context() };
}

function barrier() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

it("does not refresh a retired local read under the next account", async () => {
  const { runtime } = await fixture("sqlite");
  runtime.setAvailable(true);
  const synchronize = vi.fn();
  const pending = readLocalResource(runtime, {
    id: "retired-read",
    feature: "learning",
    collections: [],
    checkpoints: [],
    async read() {
      runtime.setScope(scopeB);
      return { complete: false };
    },
    synchronize,
  });
  await expect(pending).rejects.toMatchObject({ code: "retired" });
  expect(synchronize).not.toHaveBeenCalled();
});

it("fences compound checkpoint reads before and after an A-to-B-to-A admission", async () => {
  const { storage, runtime, context: oldContext } = await fixture("sqlite");
  await oldContext.commit({
    origin: "remote",
    upserts: [projectedRecord("podcast-feeds", "1", { id: 1 })],
    checkpoint: {
      id: "membership",
      recipe: 1,
      cursor: { ids: ["1"] },
      coverage: "complete",
      snapshot: null,
      synchronizedAt: 1,
    },
  });
  const original = storage.checkpointIdPage!.bind(storage);
  const entered = barrier(),
    completion = barrier();
  const reads = vi
    .spyOn(storage, "checkpointIdPage")
    .mockImplementationOnce(async (scope, query, signal) => {
      const page = await original(scope, query, signal);
      entered.release();
      await completion.promise;
      return page;
    });
  const query = {
    checkpointId: "membership",
    collection: "podcast-feeds" as const,
    limit: 1,
  };
  const pending = oldContext.checkpointIdPage!(query);
  const rejected = expect(pending).rejects.toMatchObject({ code: "retired" });
  await entered.promise;
  expect(reads).toHaveBeenCalledWith(scopeA, query, oldContext.signal);
  runtime.setScope(scopeB);
  await runtime.context();
  runtime.setScope(scopeA);
  const current = await runtime.context();
  completion.release();
  await rejected;
  reads.mockClear();
  await expect(oldContext.checkpointIdPage!(query)).rejects.toMatchObject({
    code: "retired",
  });
  expect(reads).not.toHaveBeenCalled();
  expect((await current.checkpointIdPage!(query)).records).toHaveLength(1);
});

it("normalizes and fences Library snapshots across A-to-B-to-A admission", async () => {
  const { storage, runtime, context: oldContext } = await fixture("sqlite");
  await oldContext.commit({
    origin: "remote",
    upserts: [projectedRecord("library-sources", "source", { title: "saved" })],
  });
  const original = storage.libraryPageSnapshot!.bind(storage);
  const entered = barrier(),
    completion = barrier();
  const reads = vi
    .spyOn(storage, "libraryPageSnapshot")
    .mockImplementationOnce(async (scope, query, signal) => {
      const result = await original(scope, query, signal);
      entered.release();
      await completion.promise;
      return result;
    });
  const query = Object.freeze({
    sourceId: "source",
    collectionId: "shelf",
    limit: 1,
    search: "　ＴｗＯ　",
  });
  const pending = oldContext.libraryPageSnapshot!(query);
  const rejected = expect(pending).rejects.toMatchObject({ code: "retired" });
  await entered.promise;
  try {
    expect(reads).toHaveBeenCalledWith(
      scopeA,
      { ...query, search: "two" },
      oldContext.signal,
    );
    expect(query.search).toBe("　ＴｗＯ　");
    runtime.setScope(scopeB);
    await runtime.context();
    runtime.setScope(scopeA);
    const current = await runtime.context();
    reads.mockClear();
    await expect(oldContext.libraryPageSnapshot!(query)).rejects.toMatchObject({
      code: "retired",
    });
    expect(reads).not.toHaveBeenCalled();
    expect((await current.libraryPageSnapshot!(query)).source?.id).toBe(
      "source",
    );
  } finally {
    completion.release();
    await rejected;
  }
});

describe.each(["sqlite", "indexeddb"] as const)(
  "runtime display search on real %s storage",
  (adapter) => {
    it.each(["TWO", "tWo", "\t Two \n", "　ＴｗＯ　"])(
      "matches the projected normalized index for %j without mutating the query",
      async (search) => {
        const { storage, context } = await fixture(adapter);
        const row = projectedRecord(
          "library-items",
          "Book-A",
          { title },
          {
            search: "　Ｌｏｃａｌ Ｆｉｒｓｔ Ｔｗｏ Ｃｈａｐｔｅｒｓ　",
          },
        );
        expect(row.search).toBe("local first two chapters");
        await context.commit({ origin: "remote", upserts: [row] });
        const query = Object.freeze({
          collection: "library-items" as const,
          search,
          limit: 1,
        });
        // Call through to real storage, but also assert the runtime boundary: storage
        // validation defensively normalizes too and must not hide a raw runtime query.
        const reads = vi.spyOn(storage, "query");
        const page = await context.query(query);
        expect(reads).toHaveBeenLastCalledWith(scopeA, {
          ...query,
          search: "two",
        });
        expect(query.search).toBe(search);
        expect(page.records).toHaveLength(1);
        expect(page.records[0]).toMatchObject({
          id: "Book-A",
          search: "local first two chapters",
          value: { title },
        });
        expect(page.next).toBeNull();
      },
    );

    it("normalizes only search, preserving exact parent/IDs, exclusive cursor ties, limits and account isolation", async () => {
      const { storage, context } = await fixture(adapter);
      const parent = " Shelf Ａ ";
      const first = " Book Ａ ",
        second = " Book Ｂ ",
        last = " Book Ｃ ";
      const order = " Order Ａ ",
        later = " Order Ｂ ";
      const record = (id: string, ordering = order, owner = parent) =>
        projectedRecord(
          "library-items",
          id,
          { title },
          { parent: owner, order: ordering, search: title },
        );
      const wrongParent = " Book Ａ-other ",
        foreign = " Book Ａ-foreign ";
      await context.commit({
        origin: "remote",
        upserts: [
          record(first),
          record(second),
          record(last, later),
          record(" Book Ａ-extra "),
          record(wrongParent, order, "shelf a"),
          projectedRecord(
            "notes",
            second,
            { title: "Two other collection" },
            { parent, order, search: "Two" },
          ),
        ],
      });
      const otherGeneration = await storage.admit(scopeB);
      await storage.apply(scopeB, otherGeneration, {
        origin: "remote",
        upserts: [record(foreign)],
      });
      const ids = Object.freeze([
        last,
        second,
        first,
        wrongParent,
        foreign,
        " Missing ",
      ]);
      const after = Object.freeze({ order, id: first });
      const query: LocalQuery = Object.freeze({
        collection: "library-items",
        parent,
        ids,
        after,
        search: "　ＴｗＯ　",
        limit: 1,
      });
      const reads = vi.spyOn(storage, "query");
      const page = await context.query(query);
      expect(reads).toHaveBeenLastCalledWith(scopeA, {
        ...query,
        search: "two",
      });
      const forwarded = reads.mock.calls[0][1];
      expect(forwarded.ids).toBe(ids);
      expect(forwarded.after).toBe(after);
      expect(query.search).toBe("　ＴｗＯ　");
      expect(page.records.map((row) => row.id)).toEqual([second]);
      expect(page.next).toEqual({ order, id: second });
      const tail = await context.query({ ...query, after: page.next! });
      expect(tail.records.map((row) => row.id)).toEqual([last]);
      expect(tail.next).toBeNull();
      expect(await context.query({ ...query, ids: [] })).toEqual({
        records: [],
        next: null,
      });
      for (const limit of [0, LOCAL_DATA_LIMITS.page + 1]) {
        await expect(context.query({ ...query, limit })).rejects.toMatchObject({
          code: "invalid-data",
        });
      }
      const unfiltered: LocalQuery = {
        collection: "library-items",
        parent,
        limit: 1,
      };
      const saved = await context.query(unfiltered);
      expect(reads).toHaveBeenLastCalledWith(scopeA, unfiltered);
      expect(reads.mock.calls.at(-1)![1]).not.toHaveProperty("search");
      expect(await context.query({ ...unfiltered, search: "\t　\n" })).toEqual(
        saved,
      );
      expect(reads).toHaveBeenLastCalledWith(scopeA, {
        ...unfiltered,
        search: "",
      });
    });

    it("fences normalized reads both before storage and after completion across admission A-to-B-to-A", async () => {
      const { storage, runtime, context: oldContext } = await fixture(adapter);
      await oldContext.commit({
        origin: "remote",
        upserts: [
          projectedRecord(
            "library-items",
            "Book-A",
            { title },
            { search: title },
          ),
        ],
      });
      const originalQuery = storage.query.bind(storage);
      const entered = barrier(),
        completion = barrier();
      const reads = vi
        .spyOn(storage, "query")
        .mockImplementationOnce(async (scope, query) => {
          const page = await originalQuery(scope, query);
          entered.release();
          await completion.promise;
          return page;
        });
      const query: LocalQuery = {
        collection: "library-items",
        search: "Two",
        limit: 1,
      };
      const oldRead = oldContext.query(query);
      const rejected = expect(oldRead).rejects.toMatchObject({
        code: "retired",
      });
      await entered.promise;
      const oldAdmission = runtime.getAdmission()!;
      try {
        expect(reads).toHaveBeenCalledWith(scopeA, { ...query, search: "two" });
        runtime.setScope(scopeB);
        const other = await runtime.context();
        await other.commit({
          origin: "remote",
          upserts: [
            projectedRecord(
              "library-items",
              "Book-B",
              { title: "Two foreign chapters" },
              { search: "Two" },
            ),
          ],
        });
        runtime.setScope(scopeA);
        const current = await runtime.context();
        expect(current.scope).toBe(scopeA);
        expect(runtime.getAdmission()!.epoch).toBeGreaterThan(
          oldAdmission.epoch,
        );
        expect(oldContext.signal.aborted).toBe(true);
        reads.mockClear();
        await expect(oldContext.query(query)).rejects.toMatchObject({
          code: "retired",
        });
        expect(reads).not.toHaveBeenCalled();
        expect(
          (await current.query(query)).records.map((row) => row.id),
        ).toEqual(["Book-A"]);
        expect(reads).toHaveBeenCalledTimes(1);
      } finally {
        completion.release();
        await rejected;
      }
    });

    it("finds a newly ingested Library row with 'Two' after explicit refresh on the same account", async () => {
      const { storage, runtime, context } = await fixture(adapter);
      const sourceId = "builtin:reading:local";
      const book = (id: number, bookTitle: string) => ({
        item_db_id: id,
        item_id: `epub:book-${id}:0`,
        title: bookTitle,
        item_type: "epub",
        mode_capabilities: { reading: "native" },
      });
      const earlier = book(1, "One Chapter"),
        ingested = book(2, title);
      const response = (items: ReturnType<typeof book>[]) =>
        Response.json({
          sources: [
            {
              source_db_id: 1,
              source_id: sourceId,
              source_type: "reading",
              title: "Reading",
              items,
              item_count: items.length,
              items_offset: 0,
              items_limit: 50,
              has_more_items: false,
            },
          ],
        });
      // Unit-test transport seam only; this is not HTTP or native qualification.
      const request = vi.fn(async (_path: string, _init: RequestInit) =>
        response([earlier]),
      );
      const options = { sourceId, locale: "en-US", limit: 50 };
      const all = libraryPageLocalResource(request, options);
      const searched = libraryPageLocalResource(request, {
        ...options,
        search: "Two",
      });
      expect(searched.id).toBe(all.id);
      await all.synchronize(context);
      expect((await searched.read(context)).data?.source?.items).toEqual([]);
      const admission = runtime.getAdmission();
      request.mockResolvedValueOnce(response([earlier, ingested]));
      runtime.setAvailable(true);
      try {
        const refreshed = await readLocalResource(runtime, searched, {
          refresh: true,
        });
        expect(refreshed.source?.items).toEqual([ingested]);
      } finally {
        runtime.setAvailable(false);
      }
      expect(runtime.getAdmission()).toEqual(admission);
      request.mockRejectedValue(new TypeError("offline"));
      const unfiltered = await all.read(context);
      const matched = await searched.read(context);
      expect(unfiltered.data?.source?.items).toEqual([earlier, ingested]);
      expect(matched.data?.source?.items).toEqual([ingested]);
      expect(matched.complete).toBe(true);
      expect(
        (
          await storage.query(scopeA, {
            collection: "library-items",
            ids: ["2"],
            limit: 1,
          })
        ).records[0],
      ).toMatchObject({
        search: "local first two chapters",
        value: { title },
      });
      expect(request).toHaveBeenCalledTimes(2);
      for (const [path, init] of request.mock.calls) {
        const url = new URL(path, "https://normalized-search.test");
        expect(url.pathname).toBe("/api/content/local-source-library");
        expect(url.searchParams.get("items_offset")).toBe("0");
        expect(url.searchParams.has("search_query")).toBe(false);
        // Acquisition composes a deadline signal with the admission signal.
        expect(init.signal).toBeInstanceOf(AbortSignal);
      }
    });
  },
);

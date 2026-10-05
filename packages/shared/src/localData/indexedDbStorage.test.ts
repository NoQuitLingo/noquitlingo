import { afterEach, expect, it, vi } from "vitest";
import {
  IDBFactory,
  IDBIndex,
  IDBKeyRange,
  IDBObjectStore,
} from "fake-indexeddb";
import { createCacheScope } from "../clientCache/identity";
import { createIndexedDbLocalDataStorage } from "./indexedDbStorage";
import { projectedRecord } from "./records";

const scope = createCacheScope("https://point-reads.test", "a");
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("bounds exact-ID reads to unique requested keys while preserving filters and keyset order", async () => {
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  const storage = await createIndexedDbLocalDataStorage(new IDBFactory());
  const generation = await storage.admit(scope);
  const record = (id: string, order: string, parent = "book") =>
    projectedRecord(
      "notes",
      id,
      { text: `Saved ${id}` },
      { parent, order, search: `Saved ${id}` },
    );
  const rows = [
    ...Array.from({ length: 225 }, (_, index) =>
      record(`unrelated:${index}`, "0"),
    ),
    record("zeta", "a"),
    record("beta", "a"),
    record("later", "b"),
    record("other-parent", "a", "elsewhere"),
  ];
  for (let index = 0; index < rows.length; index += 100) {
    await storage.apply(scope, generation, {
      origin: "remote",
      upserts: rows.slice(index, index + 100),
    });
  }
  const otherScope = createCacheScope("https://point-reads.test", "b");
  const otherGeneration = await storage.admit(otherScope);
  await storage.apply(otherScope, otherGeneration, {
    origin: "remote",
    upserts: [record("missing", "a")],
  });

  const cursors = vi.spyOn(IDBIndex.prototype, "openCursor");
  const reads = vi.spyOn(IDBObjectStore.prototype, "get");
  const query = {
    collection: "notes" as const,
    parent: "book",
    search: "SAVED",
    ids: ["later", "zeta", "beta", "beta", "missing", "other-parent"],
    limit: 2,
  };
  const first = await storage.query(scope, query);
  expect(first.records.map((row) => row.id)).toEqual(["beta", "zeta"]);
  expect(first.next).toEqual({ order: "a", id: "zeta" });
  expect(reads).toHaveBeenCalledTimes(5);
  expect(cursors).not.toHaveBeenCalled();

  const second = await storage.query(scope, { ...query, after: first.next! });
  expect(second.records.map((row) => row.id)).toEqual(["later"]);
  expect(second.next).toBeNull();
  expect(await storage.query(scope, { ...query, ids: [] })).toEqual({
    records: [],
    next: null,
  });
  expect(reads).toHaveBeenCalledTimes(10);
  expect(cursors).not.toHaveBeenCalled();
});

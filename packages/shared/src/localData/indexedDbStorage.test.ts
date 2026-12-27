import { afterEach, expect, it, vi } from "vitest";
import {
  IDBDatabase,
  IDBFactory,
  IDBIndex,
  IDBKeyRange,
  IDBObjectStore,
} from "fake-indexeddb";
import { createCacheScope } from "../clientCache/identity";
import type {
  LocalChange,
  LocalCheckpoint,
  LocalCollection,
  LocalOperation,
  NewLocalOperation,
} from "./contracts";
import { createIndexedDbLocalDataStorage } from "./indexedDbStorage";
import { projectedRecord } from "./records";
import { localInputDigest } from "./identity";

const scope = createCacheScope("https://point-reads.test", "a");
const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse()) dispose();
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

it.each([1, 2, 3])("upgrades v%i to v4", async (version) => {
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  const activeCheckpoint: LocalCheckpoint = {
    id: "statistics:active:UTC",
    recipe: 1,
    coverage: "complete",
    snapshot: "snapshot",
    cursor: { id: "snapshot" },
    synchronizedAt: 1,
  };
  const factory = new IDBFactory();
  const legacy = await new Promise<IDBDatabase>((resolve, reject) => {
    const opening = factory.open("noquitlingo-client-data", version);
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => resolve(opening.result);
    opening.onupgradeneeded = () => {
      const db = opening.result;
      db.createObjectStore("scopes", { keyPath: "scope" }).put({
        scope,
        generation: 7,
        sequence: version === 3 ? 51 : 50,
      });
      const records = db.createObjectStore("records", {
        keyPath: ["scope", "collection", "id"],
      });
      records.createIndex("ordered", ["scope", "collection", "order", "id"]);
      records.createIndex("parent", [
        "scope",
        "collection",
        "parent",
        "order",
        "id",
      ]);
      records.put({
        ...projectedRecord(
          "statistics-inclusions",
          "snapshot:event",
          { eventId: "event" },
          { parent: "snapshot", order: version === 3 ? "" : "snapshot:event" },
        ),
        scope,
        pendingOperation: null,
      });
      records.put({
        ...projectedRecord(
          "statistics-inclusions",
          "snapshot:custom",
          { eventId: "custom" },
          { parent: "snapshot", order: "retained" },
        ),
        scope,
      });
      records.put({
        ...projectedRecord("notes", "same", { text: "saved" }),
        scope,
        pendingOperation: "op:49",
      });
      db.createObjectStore("checkpoints", { keyPath: ["scope", "id"] }).put({
        ...activeCheckpoint,
        scope,
      });
      const operations = db.createObjectStore("operations", {
        keyPath: ["scope", "id"],
      });
      operations.createIndex("pending", ["scope", "state", "sequence"]);
      operations.createIndex("entity", ["scope", "collection", "entityId"]);
      if (version >= 2)
        operations.createIndex("entity-state", [
          "scope",
          "collection",
          "entityId",
          "state",
          "sequence",
        ]);
      if (version === 3) {
        const target = "epub:study:2";
        const entityId = `study:${localInputDigest(target)}`;
        records.put({
          ...projectedRecord(
            "review-items",
            entityId,
            {
              snapshot: {
                protocol_version: 1,
                domain: "study",
                target,
                basis: "sha256:" + "1".repeat(64),
              },
              data: { progress: { current_index: 8 } },
              head: "old-study",
            },
            { parent: "study" },
          ),
          scope,
          pendingOperation: "old-study",
        });
        operations.put({
          scope,
          id: "old-study",
          entityId,
          collection: "review-items",
          command: "learning.evidence",
          payload: {
            protocol_version: 1,
            domain: "study",
            target,
            command: { type: "reading.lookup", value: { word: "Pan" } },
          },
          basis: "sha256:" + "1".repeat(64),
          sequence: 51,
          state: "pending",
        });
      }
      for (let i = 0; i < 50; i++) {
        const operation: LocalOperation = {
          id: `op:${i}`,
          command: "notes.update",
          collection: "notes",
          entityId: "same",
          payload: { edit: i },
          basis: null,
          sequence: i + 1,
          state: i === 25 ? "conflict" : i === 40 ? "restricted" : "pending",
        };
        operations.put({ ...operation, scope });
      }
    };
  });
  cleanup.push(() => legacy.close());
  legacy.onversionchange = () => legacy.close();
  const open = factory.open.bind(factory);
  let database!: IDBDatabase;
  vi.spyOn(factory, "open").mockImplementation((name, version) => {
    const opening = open(name, version);
    opening.addEventListener("success", () => {
      database = opening.result;
    });
    return opening;
  });
  const storage = await createIndexedDbLocalDataStorage(factory);
  cleanup.push(() => database.close());
  expect(database.version).toBe(4);
  expect(await storage.generation(scope)).toBe(7);
  expect(
    await storage.query(scope, {
      collection: "statistics-inclusions",
      parent: "snapshot",
      limit: 10,
    }),
  ).toMatchObject({
    records: [
      {
        id: "snapshot:event",
        order: "",
        parent: "snapshot",
        value: { eventId: "event" },
        pendingOperation: null,
      },
      {
        id: "snapshot:custom",
        order: "retained",
        parent: "snapshot",
        value: { eventId: "custom" },
      },
    ],
    next: null,
  });
  const histories = vi.spyOn(IDBIndex.prototype, "getAll");
  const keys = vi.spyOn(IDBIndex.prototype, "openKeyCursor");
  const replay = await storage.operations(scope, 100);
  expect(replay.map((row) => row.id)).toEqual(
    Array.from({ length: 25 }, (_, i) => `op:${i}`),
  );
  expect(replay[0]).toEqual({
    id: "op:0",
    command: "notes.update",
    collection: "notes",
    entityId: "same",
    payload: { edit: 0 },
    basis: null,
    sequence: 1,
    state: "pending",
  });
  expect(histories).not.toHaveBeenCalled();
  expect(keys).toHaveBeenCalledTimes(2);
  expect(
    (
      await storage.query(scope, {
        collection: "notes",
        ids: ["same"],
        limit: 1,
      })
    ).records[0],
  ).toMatchObject({
    id: "same",
    order: "same",
    value: { text: "saved" },
    pendingOperation: "op:49",
  });
  expect(await storage.checkpoint(scope, activeCheckpoint.id)).toEqual(
    activeCheckpoint,
  );
  const tx = database.transaction("operations", "readonly");
  const count = tx.objectStore("operations").count();
  expect(
    await new Promise<number>((resolve, reject) => {
      count.onsuccess = () => resolve(count.result);
      count.onerror = () => reject(count.error);
    }),
  ).toBe(version === 3 ? 51 : 50);
  if (version === 3) {
    const target = "epub:study:2",
      entityId = `study:v3:en:${localInputDigest(target)}`;
    expect(
      (
        await storage.query(scope, {
          collection: "review-items",
          parent: "study:en",
          limit: 5,
        })
      ).records,
    ).toMatchObject([
      {
        id: entityId,
        order: entityId,
        pendingOperation: "old-study",
        value: {
          failure: "conflict",
          requiresPreparation: true,
          data: { progress: { current_index: 8 } },
        },
      },
    ]);
    const raw = database
      .transaction("operations", "readonly")
      .objectStore("operations")
      .get([scope, "old-study"]);
    const op = await new Promise<LocalOperation>((resolve, reject) => {
      raw.onsuccess = () => resolve(raw.result);
      raw.onerror = () => reject(raw.error);
    });
    expect(op).toMatchObject({ entityId, sequence: 51, state: "conflict" });
    expect(op.payload).toEqual({
      protocol_version: 1,
      domain: "study",
      target,
      command: { type: "reading.lookup", value: { word: "Pan" } },
    });
  }
});

async function fixture() {
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  const factory = new IDBFactory();
  const open = factory.open.bind(factory);
  let database!: IDBDatabase;
  vi.spyOn(factory, "open").mockImplementation((name, version) => {
    const opening = open(name, version);
    opening.addEventListener("success", () => {
      database = opening.result;
    });
    return opening;
  });
  const storage = await createIndexedDbLocalDataStorage(factory);
  cleanup.push(() => database.close());
  const generation = await storage.admit(scope);
  return { storage, generation, database };
}
it("reads bounded unfiltered index pages with scoped parent/keyset order and a single sentinel", async () => {
  const f = await fixture();
  const rows = Array.from({ length: 225 }, (_, index) =>
    projectedRecord(
      "notes",
      `row:${String(index).padStart(3, "0")}`,
      { text: `Saved ${index}` },
      { parent: "book", order: "same", revision: "revision-a" },
    ),
  );
  for (let offset = 0; offset < rows.length; offset += 200)
    await f.storage.apply(scope, f.generation, {
      origin: "remote",
      upserts: rows.slice(offset, offset + 200),
    });
  await f.storage.apply(scope, f.generation, {
    origin: "remote",
    upserts: [
      projectedRecord(
        "notes",
        "foreign-parent",
        { text: "Other parent" },
        { parent: "other", order: "0" },
      ),
      projectedRecord(
        "vocabulary",
        "row:000",
        { text: "Other collection" },
        { parent: "book", order: "0" },
      ),
    ],
  });
  const other = createCacheScope("https://point-reads.test", "b");
  const otherGeneration = await f.storage.admit(other);
  await f.storage.apply(other, otherGeneration, {
    origin: "remote",
    upserts: [
      projectedRecord(
        "notes",
        "row:000",
        { text: "Other account" },
        { parent: "book", order: "0" },
      ),
    ],
  });
  const bulk = vi.spyOn(IDBIndex.prototype, "getAll");
  const cursors = vi.spyOn(IDBIndex.prototype, "openCursor");
  const query = { collection: "notes" as const, parent: "book", limit: 200 };
  const first = await f.storage.query(scope, query);
  expect(first.records).toEqual(
    rows.slice(0, 200).map((row) => ({ ...row, pendingOperation: null })),
  );
  expect(first.next).toEqual({ order: "same", id: "row:199" });
  const second = await f.storage.query(scope, { ...query, after: first.next! });
  expect(second.records).toEqual(
    rows.slice(200).map((row) => ({ ...row, pendingOperation: null })),
  );
  expect(second.next).toBeNull();
  expect(
    await f.storage.query(scope, {
      ...query,
      after: { order: "same", id: "row:224" },
    }),
  ).toEqual({ records: [], next: null });
  await expect(
    f.storage.query(scope, { ...query, limit: 0 }),
  ).rejects.toMatchObject({ code: "invalid-data" });
  const unfiltered = await f.storage.query(scope, {
    collection: "notes",
    limit: 2,
  });
  expect(unfiltered.records.map((row) => row.id)).toEqual([
    "foreign-parent",
    "row:000",
  ]);
  expect(unfiltered.next).toEqual({ order: "same", id: "row:000" });
  expect(bulk.mock.calls.map(([, count]) => count)).toEqual([201, 201, 201, 3]);
  expect(cursors).not.toHaveBeenCalled();
});

it("keeps filtered cursor traversal across unmatched rows and exclusive continuation", async () => {
  const f = await fixture();
  const rows = Array.from({ length: 202 }, (_, index) =>
    projectedRecord(
      "notes",
      `row:${String(index).padStart(3, "0")}`,
      { text: `Saved ${index}` },
      {
        parent: "book",
        order: "same",
        search: index >= 200 ? "NEEDLE" : "haystack",
      },
    ),
  );
  for (let offset = 0; offset < rows.length; offset += 200)
    await f.storage.apply(scope, f.generation, {
      origin: "remote",
      upserts: rows.slice(offset, offset + 200),
    });
  await f.storage.apply(scope, f.generation, {
    origin: "remote",
    upserts: [
      projectedRecord(
        "notes",
        "foreign",
        { text: "Hidden" },
        { parent: "other", order: "0", search: "NEEDLE" },
      ),
    ],
  });
  const bulk = vi.spyOn(IDBIndex.prototype, "getAll");
  const cursors = vi.spyOn(IDBIndex.prototype, "openCursor");
  const query = {
    collection: "notes" as const,
    parent: "book",
    search: "  NEEDLE  ",
    limit: 1,
  };
  const first = await f.storage.query(scope, query);
  expect(first.records.map((row) => row.id)).toEqual(["row:200"]);
  expect(first.next).toEqual({ order: "same", id: "row:200" });
  const second = await f.storage.query(scope, { ...query, after: first.next! });
  expect(second.records.map((row) => row.id)).toEqual(["row:201"]);
  expect(second.next).toBeNull();
  expect(await f.storage.query(scope, { ...query, search: "absent" })).toEqual({
    records: [],
    next: null,
  });
  expect(cursors).toHaveBeenCalledTimes(3);
  expect(bulk).not.toHaveBeenCalled();
});

const note = (
  id: string,
  text = id,
  collection: LocalCollection = "notes",
  pendingOperation: string | null = null,
) => ({
  ...projectedRecord(collection, id, { text }),
  pendingOperation,
});
const operation = (
  id: string,
  entityId: string,
  text: string,
): NewLocalOperation => ({
  id,
  command: "notes.update",
  collection: "notes",
  entityId,
  payload: { text },
  basis: "original-basis",
});
const checkpoint = (snapshot: string): LocalCheckpoint => ({
  id: "notes",
  recipe: 1,
  cursor: snapshot,
  coverage: "complete",
  snapshot,
  synchronizedAt: 1,
});

it("pipelines independent protection and writes in one transaction, finishing all upserts before pipelined removals", async () => {
  const f = await fixture();
  await f.storage.apply(scope, f.generation, {
    origin: "local",
    upserts: [note("old")],
  });
  const trace: Array<{ phase: string; id: string }> = [];
  const count = IDBIndex.prototype.count;
  vi.spyOn(IDBIndex.prototype, "count").mockImplementation(function (
    this: IDBIndex,
    key,
  ) {
    const id = String(((key as IDBKeyRange).lower as unknown[])[2]);
    trace.push({ phase: "count", id });
    const pending = count.call(this, key);
    pending.addEventListener("success", () =>
      trace.push({ phase: "count-complete", id }),
    );
    return pending;
  });
  const put = IDBObjectStore.prototype.put;
  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
    this: IDBObjectStore,
    value,
    key,
  ) {
    const pending = put.call(this, value, key);
    if (this.name === "records") {
      const id = String(value.id);
      trace.push({ phase: "put", id });
      pending.addEventListener("success", () =>
        trace.push({ phase: "put-complete", id }),
      );
    }
    return pending;
  });
  const remove = IDBObjectStore.prototype.delete;
  vi.spyOn(IDBObjectStore.prototype, "delete").mockImplementation(function (
    this: IDBObjectStore,
    key,
  ) {
    if (this.name === "records")
      trace.push({ phase: "delete", id: String((key as unknown[])[2]) });
    return remove.call(this, key);
  });
  await f.storage.apply(scope, f.generation, {
    origin: "remote",
    upserts: [note("a"), note("b"), note("c")],
    removals: [
      { collection: "notes", id: "a" },
      { collection: "notes", id: "old" },
    ],
  });
  expect(trace.slice(0, 3)).toEqual(
    ["a", "b", "c"].map((id) => ({ phase: "count", id })),
  );
  const firstRemoval = trace.findIndex(
    (event, index) => index >= 3 && event.phase === "count" && event.id === "a",
  );
  expect(
    trace
      .slice(0, firstRemoval)
      .filter((event) => event.phase === "put-complete")
      .map((event) => event.id),
  ).toEqual(["a", "b", "c"]);
  expect(trace.slice(firstRemoval, firstRemoval + 2)).toEqual(
    ["a", "old"].map((id) => ({ phase: "count", id })),
  );
  expect(
    (
      await f.storage.query(scope, { collection: "notes", limit: 10 })
    ).records.map((row) => row.id),
  ).toEqual(["b", "c"]);
});

it("preserves mixed pending/conflict/restricted entities while ingesting and removing unprotected remote records", async () => {
  const f = await fixture();
  for (const state of ["pending", "conflict", "restricted"] as const) {
    await f.storage.apply(scope, f.generation, {
      origin: "local",
      upserts: [note(state, `local ${state}`)],
      operation: operation(`op-${state}`, state, `local ${state}`),
    });
    if (state !== "pending")
      await f.storage.quarantine(scope, `op-${state}`, state);
  }
  await f.storage.apply(scope, f.generation, {
    origin: "local",
    upserts: [note("free", "old"), note("remove", "old")],
  });
  await f.storage.apply(scope, f.generation, {
    origin: "remote",
    upserts: [
      note("pending", "server"),
      note("conflict", "server"),
      note("restricted", "server"),
      note("free", "updated"),
      note("pending", "other collection", "vocabulary"),
      note("overlap", "new"),
    ],
    removals: ["pending", "conflict", "restricted", "remove", "overlap"].map(
      (id) => ({ collection: "notes", id }),
    ),
  });
  const notes = new Map(
    (
      await f.storage.query(scope, { collection: "notes", limit: 10 })
    ).records.map((row) => [row.id, row]),
  );
  for (const state of ["pending", "conflict", "restricted"])
    expect(notes.get(state)).toMatchObject({
      value: { text: `local ${state}` },
      pendingOperation: `op-${state}`,
    });
  expect(notes.get("free")).toMatchObject({
    value: { text: "updated" },
    pendingOperation: null,
  });
  expect(notes.has("remove")).toBe(false);
  expect(notes.has("overlap")).toBe(false);
  expect(
    (await f.storage.query(scope, { collection: "vocabulary", limit: 10 }))
      .records[0],
  ).toMatchObject({ id: "pending", value: { text: "other collection" } });
  expect((await f.storage.operations(scope, 10)).map((row) => row.id)).toEqual([
    "op-pending",
  ]);
});

it.each(["local", "remote"] as const)(
  "keeps duplicate %s upserts in list order with last value/metadata winning, then applies overlapping removals",
  async (origin) => {
    const f = await fixture();
    await f.storage.apply(scope, f.generation, {
      origin,
      upserts: [
        note("same", "first", "notes", "first-pending"),
        note("same", "other-first", "vocabulary"),
        note("overlap", "first"),
        note("same", "middle", "notes", "middle-pending"),
        note("keep"),
        note("overlap", "last"),
        {
          ...note("same", "last", "notes", "last-pending"),
          parent: "last-parent",
          order: "last-order",
          revision: "last-revision",
        },
        note("same", "other-last", "vocabulary"),
      ],
      removals: [
        { collection: "notes", id: "overlap" },
        { collection: "notes", id: "overlap" },
      ],
    });
    const notes = (
      await f.storage.query(scope, { collection: "notes", limit: 10 })
    ).records;
    expect(notes.map((row) => row.id).sort()).toEqual(["keep", "same"]);
    expect(notes.find((row) => row.id === "same")).toMatchObject({
      value: { text: "last" },
      pendingOperation: "last-pending",
      parent: "last-parent",
      order: "last-order",
      revision: "last-revision",
    });
    expect(
      (await f.storage.query(scope, { collection: "vocabulary", limit: 10 }))
        .records[0].value,
    ).toEqual({ text: "other-last" });
  },
);

it("acknowledges only the exact receipt before protection checks, preserving a newer pending edit and its flag", async () => {
  const f = await fixture();
  const first = await f.storage.apply(scope, f.generation, {
    origin: "local",
    upserts: [note("a", "first")],
    operation: operation("one", "a", "first"),
  });
  const second = await f.storage.apply(scope, f.generation, {
    origin: "local",
    upserts: [note("a", "second")],
    operation: operation("two", "a", "second"),
  });
  if (first.status !== "committed" || second.status !== "committed")
    throw new Error("Missing local commit");
  await f.storage.apply(scope, f.generation, {
    origin: "remote",
    receipt: { id: "one", sequence: first.sequence + 100 },
    upserts: [note("a", "wrong receipt")],
  });
  expect((await f.storage.operations(scope, 10)).map((row) => row.id)).toEqual([
    "one",
    "two",
  ]);
  await f.storage.apply(scope, f.generation, {
    origin: "remote",
    receipt: { id: "one", sequence: first.sequence },
    upserts: [note("a", "server first"), note("unprotected", "accepted")],
    removals: [{ collection: "notes", id: "a" }],
  });
  const notes = (
    await f.storage.query(scope, { collection: "notes", limit: 10 })
  ).records;
  expect(notes.find((row) => row.id === "a")).toMatchObject({
    value: { text: "second" },
    pendingOperation: "two",
  });
  expect(notes.find((row) => row.id === "unprotected")).toMatchObject({
    value: { text: "accepted" },
  });
  expect((await f.storage.operations(scope, 10)).map((row) => row.id)).toEqual([
    "two",
  ]);
  await f.storage.apply(scope, f.generation, {
    origin: "remote",
    receipt: { id: "two", sequence: second.sequence },
    upserts: [
      note("a", "server first version"),
      note("a", "server final version"),
    ],
  });
  expect(
    (
      await f.storage.query(scope, {
        collection: "notes",
        ids: ["a"],
        limit: 1,
      })
    ).records[0],
  ).toMatchObject({
    value: { text: "server final version" },
    pendingOperation: null,
  });
  expect(await f.storage.operations(scope, 10)).toEqual([]);
});

it("publishes records, journal, checkpoint and sequence only after one strict transaction completes", async () => {
  const f = await fixture();
  await f.storage.apply(scope, f.generation, {
    origin: "local",
    upserts: [note("a", "old"), note("removed", "old")],
    checkpoint: checkpoint("old"),
  });
  const transactions = vi.spyOn(f.database, "transaction");
  const notifications: Array<{ change: LocalChange; complete: boolean }> = [];
  let complete = false;
  cleanup.push(
    f.storage.subscribe!((change) => notifications.push({ change, complete })),
  );
  let observed: Promise<unknown> | undefined;
  let duringRecords: { complete: boolean; notifications: number } | undefined;
  const order: string[] = [];
  const put = IDBObjectStore.prototype.put;
  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
    this: IDBObjectStore,
    value,
    key,
  ) {
    order.push(this.name);
    const pending = put.call(this, value, key);
    if (this.name === "records" && value.id === "b") {
      this.transaction.addEventListener("complete", () => {
        complete = true;
      });
      pending.addEventListener("success", () => {
        duringRecords = { complete, notifications: notifications.length };
        // These actual readonly transactions wait behind the complete writer;
        // they cannot observe its record phase before checkpoint/journal commit.
        observed = Promise.all([
          f.storage.query(scope, { collection: "notes", limit: 10 }),
          f.storage.checkpoint(scope, "notes"),
          f.storage.operations(scope, 10),
        ]);
      });
    }
    return pending;
  });
  const result = await f.storage.apply(scope, f.generation, {
    origin: "local",
    upserts: [note("a", "new a"), note("b", "new b")],
    removals: [{ collection: "notes", id: "removed" }],
    operation: operation("new-operation", "a", "new a"),
    checkpoint: checkpoint("new"),
    ifCheckpoint: { id: "notes", snapshot: "old" },
  });
  expect(duringRecords).toEqual({ complete: false, notifications: 0 });
  expect(result).toMatchObject({ status: "committed", sequence: 2 });
  expect(complete).toBe(true);
  expect(order).toEqual([
    "records",
    "records",
    "operations",
    "checkpoints",
    "scopes",
  ]);
  expect(
    transactions.mock.calls.filter(([, mode]) => mode === "readwrite"),
  ).toEqual([
    [
      ["scopes", "records", "checkpoints", "operations"],
      "readwrite",
      { durability: "strict" },
    ],
  ]);
  expect(notifications).toHaveLength(1);
  expect(notifications[0]).toMatchObject({
    complete: true,
    change: {
      kind: "commit",
      scope,
      generation: f.generation,
      collections: ["notes"],
    },
  });
  expect(await observed).toMatchObject([
    {
      records: [
        {
          id: "a",
          value: { text: "new a" },
          pendingOperation: "new-operation",
        },
        { id: "b", value: { text: "new b" } },
      ],
    },
    { snapshot: "new", coverage: "complete" },
    [{ id: "new-operation", sequence: 2, state: "pending" }],
  ]);
});

it.each(["abort", "quota-like"] as const)(
  "rolls back the entire pipelined transaction on %s without publishing partial records or deleting the receipt",
  async (failure) => {
    const f = await fixture();
    const original = await f.storage.apply(scope, f.generation, {
      origin: "local",
      upserts: [note("a", "original"), note("removed", "retained")],
      operation: operation("pending", "a", "original"),
      checkpoint: checkpoint("old"),
    });
    if (original.status !== "committed")
      throw new Error("Missing local commit");
    const notifications: LocalChange[] = [];
    cleanup.push(f.storage.subscribe!((change) => notifications.push(change)));
    const transactions = vi.spyOn(f.database, "transaction");
    const put = IDBObjectStore.prototype.put;
    const writes = vi
      .spyOn(IDBObjectStore.prototype, "put")
      .mockImplementation(function (this: IDBObjectStore, value, key) {
        if (this.name === "checkpoints" && failure === "quota-like")
          throw new DOMException("Quota exceeded", "QuotaExceededError");
        const pending = put.call(this, value, key);
        if (this.name === "checkpoints" && failure === "abort")
          pending.addEventListener("success", () => this.transaction.abort());
        return pending;
      });
    await expect(
      f.storage.apply(scope, f.generation, {
        origin: "remote",
        upserts: [note("a", "server"), note("new", "must roll back")],
        removals: [{ collection: "notes", id: "removed" }],
        receipt: { id: "pending", sequence: original.sequence },
        checkpoint: checkpoint("new"),
        ifCheckpoint: { id: "notes", snapshot: "old" },
      }),
    ).rejects.toThrow();
    writes.mockRestore();
    expect(notifications).toEqual([]);
    expect(
      transactions.mock.calls.filter(([, mode]) => mode === "readwrite"),
    ).toEqual([
      [
        ["scopes", "records", "checkpoints", "operations"],
        "readwrite",
        { durability: "strict" },
      ],
    ]);
    expect(
      (await f.storage.query(scope, { collection: "notes", limit: 10 }))
        .records,
    ).toMatchObject([
      { id: "a", value: { text: "original" }, pendingOperation: "pending" },
      { id: "removed", value: { text: "retained" } },
    ]);
    expect(await f.storage.checkpoint(scope, "notes")).toEqual(
      checkpoint("old"),
    );
    expect(await f.storage.operations(scope, 10)).toMatchObject([
      { id: "pending", sequence: original.sequence },
    ]);
    expect(await f.storage.generation(scope)).toBe(f.generation);
    const retry = await f.storage.apply(scope, f.generation, {
      origin: "remote",
      receipt: { id: "pending", sequence: original.sequence },
      upserts: [note("a", "server")],
      checkpoint: checkpoint("new"),
      ifCheckpoint: { id: "notes", snapshot: "old" },
    });
    expect(retry).toMatchObject({
      status: "committed",
      sequence: original.sequence + 1,
    });
    expect(await f.storage.operations(scope, 10)).toEqual([]);
  },
);

it("permanently erases one account's records and journal without touching other owners", async () => {
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  const storage = await createIndexedDbLocalDataStorage(new IDBFactory());
  const generation = await storage.admit(scope);
  const saved = projectedRecord("notes", "private", { text: "Private note" });
  await storage.apply(scope, generation, {
    origin: "local",
    upserts: [saved],
    operation: {
      id: "pending",
      command: "notes.update",
      collection: "notes",
      entityId: "private",
      payload: { text: "Private note" },
      basis: "1",
    },
  });
  for (const other of [
    createCacheScope("https://example.test", "other"),
    createCacheScope("http://desktop.local", "local:one"),
  ]) {
    const version = await storage.admit(other);
    await storage.apply(other, version, { origin: "remote", upserts: [saved] });
    await storage.purge!(scope);
    expect(
      (await storage.query(other, { collection: "notes", limit: 10 })).records,
    ).toHaveLength(1);
  }
  expect(
    (await storage.query(scope, { collection: "notes", limit: 10 })).records,
  ).toEqual([]);
  expect(await storage.operations(scope, 10)).toEqual([]);
  expect(
    await storage.apply(scope, generation, {
      origin: "remote",
      upserts: [saved],
    }),
  ).toEqual({ status: "obsolete" });
  expect(
    await storage.apply(scope, await storage.generation(scope), {
      origin: "remote",
      upserts: [saved],
    }),
  ).toEqual({ status: "obsolete" });
  await expect(storage.admit(scope)).rejects.toMatchObject({
    code: "restricted",
  });
});

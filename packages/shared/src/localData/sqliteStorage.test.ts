import { afterEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { createSqliteLocalDataStorage } from "./sqliteStorage";
import { localInputDigest } from "./identity";
import { projectedRecord } from "./records";
import { LocalDataRuntime } from "./runtime";
import { highlightsLocalResource } from "./features/vocabulary";
import { createCacheScope } from "../clientCache/identity";
import type {
  CacheSqlConnection,
  CacheSqlDatabase,
} from "../clientCache/sqliteStorage";
import type { LocalRecord } from "./contracts";
import { createLocalSqliteFixture } from "./testing/sqliteFixture";

const databases: DatabaseSync[] = [];
function open() {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  const connection: CacheSqlConnection = {
    async run(sql, values = []) {
      db.prepare(sql).run(...values);
    },
    async all<T>(sql: string, values = []) {
      return db.prepare(sql).all(...values) as T[];
    },
  };
  const driver: CacheSqlDatabase = {
    ...connection,
    async transaction(work) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = await work(connection);
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return {
    db,
    driver,
    connection,
    storage: createSqliteLocalDataStorage(driver),
  };
}
const scope = createCacheScope("https://example.test", "saved-account-a");
const record = (id: string, text = id): LocalRecord => ({
  collection: "notes",
  id,
  parent: "book",
  order: id,
  search: text,
  revision: "1",
  value: { text },
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const db of databases.splice(0)) db.close();
});

describe("durable local record contract", () => {
  it("reads one bounded Library snapshot without filling removed or missing positions", async () => {
    const { driver, storage: opening } = open();
    const storage = await opening;
    const generation = await storage.admit(scope);
    const member = (id: string, order: number): LocalRecord => ({
      ...record(`member:${id}`),
      collection: "library-memberships",
      parent: "shelf",
      order: String(order),
      value: { itemId: id },
    });
    const item = (id: string): LocalRecord => ({
      ...record(id),
      collection: "library-items",
    });
    const checkpoint = {
      id: "shelf",
      recipe: 1,
      cursor: { total: 4 },
      coverage: "complete" as const,
      snapshot: "old",
      synchronizedAt: 1,
    };
    await storage.apply(scope, generation, {
      origin: "remote",
      upserts: [
        { ...record("source"), collection: "library-sources" },
        ...["gone", "missing", "kept", "later"].map(member),
        item("kept"),
        item("later"),
        {
          ...record("removed:gone"),
          collection: "library-memberships",
          parent: "removed",
        },
      ],
      checkpoint,
    });
    const other = createCacheScope("https://example.test", "saved-account-b");
    await storage.apply(other, await storage.admit(other), {
      origin: "remote",
      upserts: [item("missing")],
    });
    const queued = vi.spyOn(driver, "all");
    const transactions = vi.spyOn(driver, "transaction");
    const query = { sourceId: "source", collectionId: "shelf", limit: 3 };
    const page = await storage.libraryPageSnapshot!(scope, query);
    expect(page.source?.id).toBe("source");
    expect(page.checkpoint).toEqual(checkpoint);
    expect(page.members.records.map((row) => row.id)).toEqual([
      "member:gone",
      "member:missing",
      "member:kept",
    ]);
    expect(page.members.next).toEqual({ order: "2", id: "member:kept" });
    expect(page.itemIds).toEqual(["missing", "kept"]);
    expect(page.items.map((row) => row.id)).toEqual(["kept"]);
    expect(queued).not.toHaveBeenCalled();
    expect(transactions).toHaveBeenCalledTimes(1);
    for (const limit of [0, 201])
      await expect(
        storage.libraryPageSnapshot!(scope, { ...query, limit }),
      ).rejects.toMatchObject({ code: "invalid-data" });
  });

  it("keeps a queued Library replacement outside source, checkpoint, membership and item reads", async () => {
    const fixture = await createLocalSqliteFixture();
    try {
      const storage = fixture.storage;
      const generation = await storage.admit(scope);
      const source = (text: string): LocalRecord => ({
        ...record("source", text),
        collection: "library-sources",
      });
      const item = (text: string): LocalRecord => ({
        ...record("a", text),
        collection: "library-items",
      });
      const checkpoint = {
        id: "shelf",
        recipe: 1,
        cursor: { total: 1 },
        coverage: "complete" as const,
        snapshot: "old",
        synchronizedAt: 1,
      };
      await storage.apply(scope, generation, {
        origin: "remote",
        checkpoint,
        upserts: [
          source("old"),
          item("old"),
          {
            ...record("member"),
            collection: "library-memberships",
            parent: "shelf",
            value: { itemId: "a" },
          },
        ],
      });
      const query = { sourceId: "source", collectionId: "shelf", limit: 1 };
      const first = storage.libraryPageSnapshot!(scope, query);
      const replacement = storage.apply(scope, generation, {
        origin: "remote",
        checkpoint: { ...checkpoint, snapshot: "new" },
        upserts: [
          source("new"),
          item("new"),
          {
            ...record("removed:a"),
            collection: "library-memberships",
            parent: "removed",
          },
        ],
      });
      expect(await first).toMatchObject({
        source: { value: { text: "old" } },
        checkpoint: { snapshot: "old" },
        itemIds: ["a"],
        items: [{ value: { text: "old" } }],
      });
      await replacement;
      expect(await storage.libraryPageSnapshot!(scope, query)).toMatchObject({
        source: { value: { text: "new" } },
        checkpoint: { snapshot: "new" },
        itemIds: [],
        items: [],
      });
    } finally {
      fixture.close();
    }
  });

  it("stops a retired Library snapshot before admission or the next dependent query", async () => {
    const { connection, driver, storage: opening } = open();
    const storage = await opening;
    const query = { sourceId: "absent", collectionId: "shelf", limit: 1 };
    const before = new AbortController();
    before.abort();
    const transactions = vi.spyOn(driver, "transaction");
    await expect(
      storage.libraryPageSnapshot!(scope, query, before.signal),
    ).rejects.toMatchObject({ code: "retired" });
    expect(transactions).not.toHaveBeenCalled();
    const during = new AbortController();
    const all = connection.all.bind(connection);
    const reads = vi
      .spyOn(connection, "all")
      .mockImplementation(
        async <T>(
          sql: string,
          values?: Parameters<CacheSqlConnection["all"]>[1],
        ) => {
          const rows = await all<T>(sql, values);
          during.abort();
          return rows;
        },
      );
    await expect(
      storage.libraryPageSnapshot!(scope, query, during.signal),
    ).rejects.toMatchObject({ code: "retired" });
    expect(reads).toHaveBeenCalledTimes(1);
    reads.mockRestore();
    expect(await storage.libraryPageSnapshot!(scope, query)).toEqual({
      source: null,
      checkpoint: null,
      members: { records: [], next: null },
      itemIds: [],
      items: [],
    });
  });

  it("reads bounded checkpoint ID positions without filling missing rows or crossing scopes", async () => {
    const { db, driver, storage: opening } = open();
    const storage = await opening;
    const generation = await storage.admit(scope);
    const checkpoint = {
      id: "test:membership",
      recipe: 1,
      cursor: { ids: ["missing", "b", "a"] },
      coverage: "complete" as const,
      snapshot: "one",
      synchronizedAt: 1,
    };
    await storage.apply(scope, generation, {
      origin: "remote",
      upserts: [record("a"), record("b")],
      checkpoint,
    });
    const other = createCacheScope("https://example.test", "saved-account-b");
    await storage.apply(other, await storage.admit(other), {
      origin: "remote",
      upserts: [record("missing", "foreign")],
      checkpoint,
    });
    const queuedRead = vi.spyOn(driver, "all");
    const transaction = vi.spyOn(driver, "transaction");
    const query = {
      checkpointId: checkpoint.id,
      collection: "notes" as const,
      limit: 2,
    };
    const page = await storage.checkpointIdPage!(scope, query);
    expect(page.checkpoint).toEqual(checkpoint);
    expect(page.records.map((row) => row.id)).toEqual(["b"]);
    expect(queuedRead).not.toHaveBeenCalled();
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(
      await storage.checkpointIdPage!(scope, {
        ...query,
        checkpointId: "absent",
      }),
    ).toEqual({ checkpoint: null, records: [] });
    for (const limit of [0, 201]) {
      await expect(
        storage.checkpointIdPage!(scope, { ...query, limit }),
      ).rejects.toMatchObject({ code: "invalid-data" });
    }
    db.prepare(
      "UPDATE local_checkpoints SET payload = ? WHERE scope = ? AND id = ?",
    ).run(
      JSON.stringify({ ...checkpoint, cursor: { ids: [42] } }),
      scope,
      checkpoint.id,
    );
    await expect(storage.checkpointIdPage!(scope, query)).rejects.toMatchObject(
      { code: "invalid-data" },
    );
  });
  it("keeps a queued replacement outside the checkpoint and first-record snapshot", async () => {
    const fixture = await createLocalSqliteFixture();
    try {
      const storage = fixture.storage;
      const generation = await storage.admit(scope);
      const checkpoint = {
        id: "test:membership",
        recipe: 1,
        cursor: { ids: ["a"] },
        coverage: "complete" as const,
        snapshot: "old",
        synchronizedAt: 1,
      };
      await storage.apply(scope, generation, {
        origin: "remote",
        upserts: [record("a", "old")],
        checkpoint,
      });
      const query = {
        checkpointId: checkpoint.id,
        collection: "notes" as const,
        limit: 1,
      };
      const first = storage.checkpointIdPage!(scope, query);
      const replacement = storage.apply(scope, generation, {
        origin: "remote",
        upserts: [record("a", "new")],
        checkpoint: { ...checkpoint, snapshot: "new" },
      });
      expect(await first).toMatchObject({
        checkpoint: { snapshot: "old" },
        records: [{ value: { text: "old" } }],
      });
      await replacement;
      expect(await storage.checkpointIdPage!(scope, query)).toMatchObject({
        checkpoint: { snapshot: "new" },
        records: [{ value: { text: "new" } }],
      });
    } finally {
      fixture.close();
    }
  });
  it("does not start the record SELECT after compound-read cancellation", async () => {
    const { connection, driver, storage: opening } = open();
    const storage = await opening;
    const generation = await storage.admit(scope);
    await storage.apply(scope, generation, {
      origin: "remote",
      upserts: [record("a")],
      checkpoint: {
        id: "test:membership",
        recipe: 1,
        cursor: { ids: ["a"] },
        coverage: "complete",
        snapshot: null,
        synchronizedAt: 1,
      },
    });
    const query = {
      checkpointId: "test:membership",
      collection: "notes" as const,
      limit: 1,
    };
    const alreadyAborted = new AbortController();
    alreadyAborted.abort();
    const transactions = vi.spyOn(driver, "transaction");
    await expect(
      storage.checkpointIdPage!(scope, query, alreadyAborted.signal),
    ).rejects.toMatchObject({ code: "retired" });
    expect(transactions).not.toHaveBeenCalled();
    const controller = new AbortController();
    const all = connection.all.bind(connection);
    const statements = vi
      .spyOn(connection, "all")
      .mockImplementation(
        async <T>(
          sql: string,
          values?: Parameters<CacheSqlConnection["all"]>[1],
        ) => {
          const rows = await all<T>(sql, values);
          controller.abort();
          return rows;
        },
      );
    await expect(
      storage.checkpointIdPage!(scope, query, controller.signal),
    ).rejects.toMatchObject({ code: "retired" });
    expect(statements).toHaveBeenCalledTimes(1);
    statements.mockRestore();
    expect(
      (await storage.checkpointIdPage!(scope, query)).records,
    ).toHaveLength(1);
  });
  it("upgrades v3 English projections without rewriting or replaying their frozen requests", async () => {
    const { db, driver, storage: opening } = open();
    const storage = await opening;
    const generation = await storage.admit(scope);
    const entityId = `mastery:${localInputDigest("look up")}`;
    const operation = {
      id: "lost-response",
      entityId,
      collection: "vocabulary" as const,
      command: "vocabulary.mastery",
      payload: { text: "look up", mastered: true },
      basis: null,
    };
    await storage.apply(scope, generation, {
      origin: "local",
      upserts: [
        projectedRecord(
          "vocabulary",
          entityId,
          { canonical_text: "look up", item_type: "phrase", mastered: true },
          { parent: "mastery" },
        ),
        projectedRecord(
          "vocabulary",
          "highlights:old:unfamiliar:words:0",
          { group: "unfamiliar", entries: { words: ["harbor"], phrases: [] } },
          { parent: "highlights:old" },
        ),
      ],
      checkpoint: {
        id: "vocabulary:highlights",
        recipe: 2,
        cursor: { revision: "v2:sha256:" + "a".repeat(64) },
        coverage: "complete",
        snapshot: "highlights:old",
        synchronizedAt: 11,
      },
      operation,
    });
    db.exec("PRAGMA user_version = 3");
    const upgraded = await createSqliteLocalDataStorage(driver);
    const migratedId = `mastery:en:${localInputDigest(["en", "phrase", "look up"])}`;
    expect(await upgraded.operations(scope, 1)).toEqual([]);
    const frozen = db
      .prepare("SELECT entity_id,payload FROM local_operations WHERE scope=?")
      .get(scope)!;
    expect(frozen.entity_id).toBe(migratedId);
    expect(JSON.parse(String(frozen.payload))).toEqual({
      ...operation,
      sequence: 1,
      state: "conflict",
      entityId: migratedId,
    });
    expect(
      (
        await upgraded.query(scope, {
          collection: "vocabulary",
          parent: "mastery:en",
          limit: 5,
        })
      ).records,
    ).toMatchObject([
      {
        id: migratedId,
        order: migratedId,
        pendingOperation: operation.id,
        value: { learning_language: "en", mastered: true },
      },
    ]);
    const runtime = new LocalDataRuntime(async () => upgraded);
    runtime.setAvailable(false);
    runtime.setScope(scope);
    try {
      expect(
        await highlightsLocalResource("en").read(await runtime.context()),
      ).toMatchObject({
        complete: true,
        data: {
          schema_version: 3,
          learning_language: "en",
          unfamiliar: { words: ["harbor"] },
          mastered: { phrases: ["look up"] },
        },
      });
    } finally {
      runtime.dispose();
    }
  });

  it("distinguishes an acknowledged empty English snapshot from missing v2 pages", async () => {
    const { db, driver, storage: opening } = open();
    const storage = await opening;
    const emptyScope = createCacheScope("https://example.test", "empty");
    for (const owner of [scope, emptyScope]) {
      const generation = await storage.admit(owner);
      const digest =
        owner === emptyScope
          ? "590d73099b8e9dfde97ba191ac064b72b6b1b95980ede395a45c37a7d2bdf1a6"
          : "a".repeat(64);
      await storage.apply(owner, generation, {
        origin: "remote",
        checkpoint: {
          id: "vocabulary:highlights",
          recipe: 2,
          cursor: { revision: "v2:sha256:" + digest },
          coverage: "complete",
          snapshot: "highlights:old",
          synchronizedAt: 11,
        },
      });
    }
    db.exec("PRAGMA user_version=3");
    const upgraded = await createSqliteLocalDataStorage(driver);
    expect(
      await upgraded.checkpoint(scope, "vocabulary:highlights:v3:en"),
    ).toBeNull();
    expect(
      await upgraded.checkpoint(emptyScope, "vocabulary:highlights:v3:en"),
    ).toMatchObject({ coverage: "complete", cursor: { pages: 0 } });
  });

  it("rolls back v3 key collisions instead of deleting, replacing, or stamping the store", async () => {
    const { db, driver, storage: opening } = open();
    const storage = await opening,
      generation = await storage.admit(scope);
    const id = `mastery:${localInputDigest("pan")}`;
    const next = `mastery:en:${localInputDigest(["en", "word", "pan"])}`;
    await storage.apply(scope, generation, {
      origin: "local",
      upserts: [
        projectedRecord(
          "vocabulary",
          id,
          { canonical_text: "pan", item_type: "word", mastered: true },
          { parent: "mastery" },
        ),
        projectedRecord(
          "vocabulary",
          next,
          { other: true },
          { parent: "mastery:en" },
        ),
      ],
    });
    db.exec("PRAGMA user_version=3");
    await expect(createSqliteLocalDataStorage(driver)).rejects.toThrow();
    expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(3);
    expect(
      (await storage.query(scope, { collection: "vocabulary", limit: 5 }))
        .records,
    ).toHaveLength(2);
  });

  it("normalizes v2 inclusion ordering without changing saved work or the active checkpoint", async () => {
    const { db, driver, storage: opening } = open();
    const storage = await opening;
    await storage.admit(scope);
    const generation = await storage.admit(scope);
    const checkpoint = {
      id: "statistics:active:UTC",
      recipe: 1,
      cursor: { id: "snapshot" },
      coverage: "complete" as const,
      snapshot: "snapshot",
      synchronizedAt: 1,
    };
    await storage.apply(scope, generation, {
      origin: "local",
      upserts: [
        {
          ...record("snapshot:event"),
          collection: "statistics-inclusions",
          parent: "snapshot",
          value: { eventId: "event" },
        },
        {
          ...record("snapshot:custom"),
          collection: "statistics-inclusions",
          parent: "snapshot",
          order: "retained",
          value: { eventId: "custom" },
        },
        record("note", "saved"),
      ],
      checkpoint,
      operation: {
        id: "unsent",
        command: "notes.update",
        collection: "notes",
        entityId: "note",
        payload: { text: "saved" },
        basis: "1",
      },
    });
    db.exec("PRAGMA user_version = 2");

    const upgraded = await createSqliteLocalDataStorage(driver);
    expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(4);
    expect(await upgraded.generation(scope)).toBe(generation);
    expect(
      await upgraded.query(scope, {
        collection: "statistics-inclusions",
        parent: "snapshot",
        limit: 1,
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
      ],
      next: { order: "", id: "snapshot:event" },
    });
    // Continuation also verifies the persisted order_key was normalized.
    expect(
      await upgraded.query(scope, {
        collection: "statistics-inclusions",
        parent: "snapshot",
        after: { order: "", id: "snapshot:event" },
        limit: 10,
      }),
    ).toMatchObject({
      records: [
        {
          id: "snapshot:custom",
          order: "retained",
          parent: "snapshot",
          value: { eventId: "custom" },
        },
      ],
      next: null,
    });
    expect(await upgraded.checkpoint(scope, checkpoint.id)).toEqual(checkpoint);
    expect(await upgraded.operations(scope, 10)).toEqual([
      {
        id: "unsent",
        command: "notes.update",
        collection: "notes",
        entityId: "note",
        payload: { text: "saved" },
        basis: "1",
        sequence: 1,
        state: "pending",
      },
    ]);
    expect(
      (await upgraded.query(scope, { collection: "notes", limit: 10 })).records,
    ).toMatchObject([
      {
        id: "note",
        order: "note",
        parent: "book",
        value: { text: "saved" },
        pendingOperation: "unsent",
      },
    ]);
  });
  it.each([undefined, "book"])(
    "seeks later pages with tied order values (parent %s)",
    async (parent) => {
      const { db, driver, storage: opening } = open();
      const storage = await opening;
      const generation = await storage.admit(scope);
      const rows = Array.from({ length: 180 }, (_, i) => ({
        ...record(String(i).padStart(3, "0")),
        order: String(Math.floor(i / 3)).padStart(3, "0"),
      }));
      await storage.apply(scope, generation, {
        origin: "remote",
        upserts: rows,
      });
      const read = vi.spyOn(driver, "all");
      const seen: string[] = [];
      let after;
      do {
        const page = await storage.query(scope, {
          collection: "notes",
          parent,
          limit: 35,
          after,
        });
        seen.push(...page.records.map((row) => row.id));
        after = page.next ?? undefined;
      } while (after);
      expect(seen).toEqual(rows.map((row) => row.id));
      for (const [sql, values] of read.mock.calls.slice(1)) {
        const plan = db
          .prepare(`EXPLAIN QUERY PLAN ${sql}`)
          .all(...(values ?? []));
        expect(
          plan.some((row) =>
            String(row.detail).includes("(order_key,id_key)>(?,?)"),
          ),
        ).toBe(true);
      }
    },
  );
  it("looks up a full ID batch by entity key instead of scanning the ordered collection", async () => {
    const { db, driver, storage: opening } = open();
    const storage = await opening;
    const generation = await storage.admit(scope);
    const ids = Array.from(
      { length: 200 },
      (_, i) => `selected:${String(i).padStart(3, "0")}`,
    );
    for (const prefix of ["unrelated:", "selected:"])
      await storage.apply(scope, generation, {
        origin: "remote",
        upserts: Array.from({ length: 200 }, (_, i) =>
          record(`${prefix}${String(i).padStart(3, "0")}`),
        ),
      });
    const read = vi.spyOn(driver, "all");
    try {
      const result = await storage.query(scope, {
        collection: "notes",
        ids: [...ids].reverse(),
        limit: 200,
      });
      expect(result.records.map((row) => row.id)).toEqual(ids);
      expect(result.next).toBeNull();
      const [sql, values] = read.mock.calls[0];
      const plan = db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...(values ?? []));
      // A bounded ID lookup is the performance contract: a scope/collection-only
      // ordering scan visits every unrelated row to look for the sentinel.
      expect(
        plan.some((row) =>
          String(row.detail).includes("(scope=? AND collection=? AND id=?)"),
        ),
      ).toBe(true);
    } finally {
      read.mockRestore();
    }
  });

  it("preserves ID-query filters, UTF-16 keyset order and account isolation", async () => {
    const storage = await open().storage;
    const generation = await storage.admit(scope);
    const saved = (
      id: string,
      order: string,
      parent = "book",
      text = "saved",
    ) => ({ ...record(id, text), order, parent });
    await storage.apply(scope, generation, {
      origin: "remote",
      upserts: [
        saved("beta", "a"),
        saved("zeta", "a"),
        saved("supplementary", "\ud83d\ude00"),
        saved("bmp", "\ue000"),
        saved("wrong-parent", "a", "elsewhere"),
        saved("wrong-search", "a", "book", "hidden"),
        { ...saved("wrong-collection", "a"), collection: "library-items" },
      ],
    });
    const other = createCacheScope("https://example.test", "saved-account-b");
    await storage.apply(other, await storage.admit(other), {
      origin: "remote",
      upserts: [saved("foreign", "a")],
    });
    const query = {
      collection: "notes" as const,
      parent: "book",
      search: "SAVED",
      limit: 2,
      ids: [
        "bmp",
        "zeta",
        "supplementary",
        "beta",
        "beta",
        "missing",
        "foreign",
        "wrong-parent",
        "wrong-search",
        "wrong-collection",
      ],
    };
    const first = await storage.query(scope, query);
    expect(first.records.map((row) => row.id)).toEqual(["beta", "zeta"]);
    expect(first.next).toEqual({ order: "a", id: "zeta" });
    const second = await storage.query(scope, { ...query, after: first.next! });
    expect(second.records.map((row) => row.id)).toEqual([
      "supplementary",
      "bmp",
    ]);
    expect(second.next).toBeNull();
    expect(await storage.query(scope, { ...query, ids: [] })).toEqual({
      records: [],
      next: null,
    });
  });

  it("rejects a retired account generation without advancing its checkpoint", async () => {
    const storage = await open().storage;
    const before = await storage.admit(scope);
    await storage.admit(scope);
    expect(
      await storage.apply(scope, before, {
        origin: "remote",
        upserts: [record("a")],
        checkpoint: {
          id: "notes",
          recipe: 1,
          cursor: 1,
          coverage: "complete",
          snapshot: "1",
          synchronizedAt: 1,
        },
      }),
    ).toEqual({ status: "obsolete" });
    expect(await storage.checkpoint(scope, "notes")).toBeNull();
    expect(
      (await storage.query(scope, { collection: "notes", limit: 10 })).records,
    ).toEqual([]);
  });
  it("targets receipts by entity while preserving newer edits and other accounts", async () => {
    const { db, connection, storage: opening } = open();
    const storage = await opening;
    const generation = await storage.admit(scope);
    const command = (id: string, text: string) => ({
      id,
      command: "notes.update",
      collection: "notes" as const,
      entityId: "a",
      payload: { text },
      basis: "1",
    });
    const first = await storage.apply(scope, generation, {
      origin: "local",
      upserts: [record("a", "first")],
      operation: command("one", "first"),
    });
    await storage.apply(scope, generation, {
      origin: "local",
      upserts: [record("a", "second")],
      operation: command("two", "second"),
    });
    const other = createCacheScope("https://example.test", "other-account");
    await storage.apply(other, await storage.admit(other), {
      origin: "local",
      upserts: [record("a", "foreign")],
      operation: command("one", "foreign"),
    });
    if (first.status !== "committed") throw new Error("Missing commit");
    expect(
      await storage.apply(scope, generation, {
        origin: "remote",
        receipt: { id: "one", sequence: first.sequence + 1 },
      }),
    ).toEqual({ status: "obsolete" });
    const writes = vi.spyOn(connection, "run");
    await storage.apply(scope, generation, {
      origin: "remote",
      receipt: { id: "one", sequence: first.sequence },
      upserts: [record("a", "server first")],
    });
    expect(
      (await storage.query(scope, { collection: "notes", limit: 10 }))
        .records[0],
    ).toMatchObject({
      value: { text: "second" },
      pendingOperation: "two",
    });
    const remaining = await storage.operations(scope, 10);
    expect(remaining.map((row) => row.id)).toEqual(["two"]);
    await storage.apply(scope, generation, {
      origin: "remote",
      receipt: { id: "two", sequence: remaining[0].sequence },
    });
    expect(
      (await storage.query(scope, { collection: "notes", limit: 10 }))
        .records[0],
    ).toMatchObject({
      value: { text: "second" },
      pendingOperation: null,
    });
    expect(
      (await storage.query(other, { collection: "notes", limit: 10 }))
        .records[0],
    ).toMatchObject({
      value: { text: "foreign" },
      pendingOperation: "one",
    });
    expect(await storage.operations(scope, 10)).toEqual([]);
    const [sql, values] = writes.mock.calls.find(([sql]) =>
      sql.startsWith("UPDATE local_records SET pending"),
    )!;
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(values ?? []));
    expect(
      plan.some((row) =>
        String(row.detail).includes("(scope=? AND collection=? AND id=?)"),
      ),
    ).toBe(true);
  });
  it("adds the replay blocker index to existing v2 data without replacing pending work", async () => {
    const { db, driver, storage: opening } = open();
    const storage = await opening;
    const generation = await storage.admit(scope);
    for (let i = 0; i < 50; i++)
      await storage.apply(scope, generation, {
        origin: "local",
        upserts: [record("same", `edit:${i}`)],
        operation: {
          id: `op:${i}`,
          command: "notes.update",
          collection: "notes",
          entityId: "same",
          payload: { edit: i },
          basis: null,
        },
      });
    await storage.quarantine(scope, "op:25", "conflict");
    // This is the unchanged v2 schema before the additive index existed.
    db.exec("DROP INDEX local_operations_blocked");
    const reopened = await createSqliteLocalDataStorage(driver);
    expect(await reopened.generation(scope)).toBe(generation);
    expect(
      (await reopened.query(scope, { collection: "notes", limit: 1 }))
        .records[0],
    ).toMatchObject({ value: { text: "edit:49" }, pendingOperation: "op:49" });
    const read = vi.spyOn(driver, "all");
    expect(
      (await reopened.operations(scope, 100)).map((row) => row.id),
    ).toEqual(Array.from({ length: 25 }, (_, i) => `op:${i}`));
    const [sql, values] = read.mock.calls[0];
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(values ?? []));
    expect(
      plan.some(
        (row) =>
          String(row.detail).includes("local_operations_blocked") &&
          String(row.detail).includes("sequence<?"),
      ),
    ).toBe(true);
    expect(
      db
        .prepare("SELECT count(*) AS n FROM local_operations WHERE scope = ?")
        .get(scope)?.n,
    ).toBe(50);
  });

  it("protects pending entities by collection across bulk upserts and removals", async () => {
    const storage = await open().storage;
    const generation = await storage.admit(scope);
    for (const id of ["shared", "held-removal"]) {
      await storage.apply(scope, generation, {
        origin: "local",
        upserts: [record(id, "offline edit")],
        operation: {
          id: `edit-${id}`,
          command: "notes.update",
          collection: "notes",
          entityId: id,
          payload: { text: "offline edit" },
          basis: "1",
        },
      });
    }
    await storage.quarantine(scope, "edit-shared", "conflict");
    await storage.apply(scope, generation, {
      origin: "remote",
      upserts: [{ ...record("held-removal"), collection: "library-items" }],
    });
    await storage.apply(scope, generation, {
      origin: "remote",
      upserts: [
        record("shared", "server edit"),
        { ...record("shared", "updated book"), collection: "library-items" },
        ...Array.from({ length: 198 }, (_, index) => record(`remote-${index}`)),
      ],
      removals: [
        { collection: "notes", id: "held-removal" },
        { collection: "library-items", id: "held-removal" },
      ],
    });
    const notes = await storage.query(scope, {
      collection: "notes",
      limit: 200,
    });
    expect(notes.records).toHaveLength(200);
    expect(
      notes.records
        .filter((row) => ["shared", "held-removal"].includes(row.id))
        .map((row) => row.value),
    ).toEqual([{ text: "offline edit" }, { text: "offline edit" }]);
    expect(
      (
        await storage.query(scope, { collection: "library-items", limit: 200 })
      ).records.map((row) => ({ id: row.id, value: row.value })),
    ).toEqual([{ id: "shared", value: { text: "updated book" } }]);
  });

  it("rolls back metadata and checkpoint together when storage rejects a batch", async () => {
    const { db, storage: opening } = open(),
      storage = await opening;
    const generation = await storage.admit(scope);
    db.exec(
      "CREATE TRIGGER reject_checkpoint BEFORE INSERT ON local_checkpoints BEGIN SELECT RAISE(ABORT, 'full'); END",
    );
    await expect(
      storage.apply(scope, generation, {
        origin: "remote",
        upserts: Array.from({ length: 200 }, (_, index) =>
          record(`row-${index}`),
        ),
        checkpoint: {
          id: "notes",
          recipe: 1,
          cursor: 1,
          coverage: "complete",
          snapshot: "1",
          synchronizedAt: 1,
        },
      }),
    ).rejects.toThrow();
    expect(
      (await storage.query(scope, { collection: "notes", limit: 10 })).records,
    ).toEqual([]);
    expect(await storage.checkpoint(scope, "notes")).toBeNull();
  });
  it("quarantines revoked writes while preserving user text", async () => {
    const storage = await open().storage,
      generation = await storage.admit(scope);
    await storage.apply(scope, generation, {
      origin: "local",
      upserts: [record("a")],
      operation: {
        id: "one",
        command: "notes.update",
        collection: "notes",
        entityId: "a",
        payload: { text: "a" },
        basis: "1",
      },
    });
    await storage.restrict(scope);
    expect(await storage.operations(scope, 10)).toEqual([]);
    expect(
      (await storage.query(scope, { collection: "notes", limit: 10 }))
        .records[0].value,
    ).toEqual({ text: "a" });
  });
});

it("permanently erases one account's records and journal without touching other owners", async () => {
  const storage = await open().storage;
  const generation = await storage.admit(scope);
  const saved = record("private");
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

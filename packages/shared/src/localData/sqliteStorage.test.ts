import { afterEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { createSqliteLocalDataStorage } from "./sqliteStorage";
import { createCacheScope } from "../clientCache/identity";
import type {
  CacheSqlConnection,
  CacheSqlDatabase,
} from "../clientCache/sqliteStorage";
import type { LocalRecord } from "./contracts";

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
  return { db, storage: createSqliteLocalDataStorage(driver) };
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
  for (const db of databases.splice(0)) db.close();
});

describe("durable local record contract", () => {
  it("keeps later locally stored pages without a remote refresh or three-page limit", async () => {
    const storage = await open().storage;
    const generation = await storage.admit(scope);
    const rows = Array.from({ length: 180 }, (_, i) =>
      record(String(i).padStart(3, "0")),
    );
    await storage.apply(scope, generation, { origin: "remote", upserts: rows });
    const seen: string[] = [];
    let after;
    do {
      const page = await storage.query(scope, {
        collection: "notes",
        limit: 36,
        after,
      });
      seen.push(...page.records.map((row) => row.id));
      after = page.next ?? undefined;
    } while (after);
    expect(seen).toEqual(rows.map((row) => row.id));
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
  it("a late receipt preserves a newer edit and the remaining pending intent", async () => {
    const storage = await open().storage,
      generation = await storage.admit(scope);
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
    if (first.status !== "committed") throw new Error("Missing commit");
    await storage.apply(scope, generation, {
      origin: "remote",
      receipt: { id: "one", sequence: first.sequence },
      upserts: [record("a", "server first")],
    });
    expect(
      (await storage.query(scope, { collection: "notes", limit: 10 }))
        .records[0].value,
    ).toEqual({ text: "second" });
    expect((await storage.operations(scope, 10)).map((row) => row.id)).toEqual([
      "two",
    ]);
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

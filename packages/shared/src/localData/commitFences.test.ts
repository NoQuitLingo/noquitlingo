import { afterEach, expect, it, vi } from "vitest";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { createCacheScope } from "../clientCache/identity";
import { createIndexedDbLocalDataStorage } from "./indexedDbStorage";
import { projectedRecord } from "./records";
import { createLocalSqliteFixture } from "./testing/sqliteFixture";

const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((fn) => fn());
  vi.unstubAllGlobals();
});
const scope = createCacheScope("https://commit-fences.test", "owner");
const checkpoint = (snapshot: string) => ({
  id: "edits",
  recipe: 1,
  snapshot,
  cursor: null,
  coverage: "complete" as const,
  synchronizedAt: 1,
});
for (const adapter of ["sqlite", "indexeddb"] as const) {
  async function fixture() {
    vi.stubGlobal("BroadcastChannel", undefined);
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    const sql =
      adapter === "sqlite" ? await createLocalSqliteFixture() : undefined;
    if (sql) cleanup.push(sql.close);
    const storage =
      sql?.storage ?? (await createIndexedDbLocalDataStorage(new IDBFactory()));
    return { storage, generation: await storage.admit(scope) };
  }
  it(`${adapter}: rejects a stale projection and its journal atomically`, async () => {
    const { storage, generation } = await fixture();
    const record = (revision: string) =>
      projectedRecord(
        "wordbooks",
        "book:1",
        { lifetime: revision },
        { revision },
      );
    await storage.apply(scope, generation, {
      origin: "remote",
      upserts: [record("A")],
    });
    const [saved] = (
      await storage.query(scope, {
        collection: "wordbooks",
        ids: ["book:1"],
        limit: 1,
      })
    ).records;
    await storage.apply(scope, generation, {
      origin: "remote",
      upserts: [record("B")],
    });
    await expect(
      storage.apply(scope, generation, {
        origin: "local",
        ifRecord: {
          collection: "wordbooks",
          id: saved.id,
          revision: saved.revision,
        },
        upserts: [record("deleted-A")],
        checkpoint: checkpoint("stale"),
        operation: {
          id: "stale",
          command: "wordbooks.edit",
          collection: "wordbooks",
          entityId: "book:1",
          payload: {},
          basis: null,
        },
      }),
    ).rejects.toThrow("conflict");
    expect(
      (
        await storage.query(scope, {
          collection: "wordbooks",
          ids: ["book:1"],
          limit: 1,
        })
      ).records[0].revision,
    ).toBe("B");
    expect(await storage.operations(scope, 10)).toEqual([]);
    expect(await storage.checkpoint(scope, "edits")).toBeNull();
  });
  it(`${adapter}: duplicate receipts cannot restore old checkpoints or projections`, async () => {
    const { storage, generation } = await fixture();
    await storage.apply(scope, generation, {
      origin: "local",
      operation: {
        id: "one",
        command: "wordbooks.edit",
        collection: "wordbooks",
        entityId: "book:1",
        payload: {},
        basis: null,
      },
    });
    const [operation] = await storage.operations(scope, 10);
    const receipt = { id: operation.id, sequence: operation.sequence };
    await storage.apply(scope, generation, {
      origin: "remote",
      receipt,
      checkpoint: checkpoint("one:ack"),
    });
    await storage.apply(scope, generation, {
      origin: "local",
      checkpoint: checkpoint("two:ack"),
    });
    expect(
      await storage.apply(scope, generation, {
        origin: "remote",
        receipt,
        checkpoint: checkpoint("one:ack"),
        upserts: [projectedRecord("wordbooks", "book:1", { stale: true })],
      }),
    ).toEqual({ status: "obsolete" });
    expect((await storage.checkpoint(scope, "edits"))?.snapshot).toBe(
      "two:ack",
    );
    expect(
      (
        await storage.query(scope, {
          collection: "wordbooks",
          ids: ["book:1"],
          limit: 1,
        })
      ).records,
    ).toEqual([]);
  });
}

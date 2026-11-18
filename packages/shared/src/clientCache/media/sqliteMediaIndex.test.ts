import { afterEach, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import type { CacheSqlDatabase } from "../sqliteStorage";
import {
  createSqliteMediaIndex,
  MEDIA_INDEX_APPLICATION_ID,
} from "./sqliteMediaIndex";
import { createFileMediaStorage } from "./fileMediaStorage";
import {
  MEDIA_CACHE_LIMITS,
  PAGE_IMAGE_CACHE_LIMITS,
  type MediaEntry,
  type MediaFiles,
} from "./types";

const databases: DatabaseSync[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const database of databases.splice(0)) database.close();
});
function open() {
  const database = new DatabaseSync(":memory:");
  databases.push(database);
  let tail: Promise<unknown> = Promise.resolve();
  const connection = {
    async run(sql: string, args: readonly (string | number | null)[] = []) {
      database.prepare(sql).run(...args);
    },
    async all<T>(sql: string, args: readonly (string | number | null)[] = []) {
      return database.prepare(sql).all(...args) as T[];
    },
  };
  const serial = <T>(work: () => Promise<T>) => {
    const operation = tail.then(work);
    tail = operation.catch(() => undefined);
    return operation;
  };
  const driver: CacheSqlDatabase = {
    run: (sql, args) => serial(() => connection.run(sql, args)),
    all: <T>(sql: string, args?: readonly (string | number | null)[]) =>
      serial(() => connection.all<T>(sql, args)),
    transaction<T>(work: Parameters<CacheSqlDatabase["transaction"]>[0]) {
      return serial(async () => {
        database.exec("BEGIN IMMEDIATE");
        try {
          const result = await work(connection);
          database.exec("COMMIT");
          return result as T;
        } catch (error) {
          database.exec("ROLLBACK");
          throw error;
        }
      });
    },
  };
  return { database, driver };
}
const key = (index: number) => index.toString(16).padStart(64, "0");
const fileId = (index: number) =>
  `${index.toString(16).padStart(32, "0")}.image`;
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
function entry(overrides: Partial<MediaEntry> = {}): MediaEntry {
  return {
    scope: "account-a",
    key: key(1),
    fileId: fileId(1),
    mime: "image/png",
    bytes: png.byteLength,
    validatedAt: 100,
    accessedAt: 100,
    retainUntil: 10_000,
    etag: '"v1"',
    ...overrides,
  };
}
it("enforces an independent page quota while retaining the stricter cover byte budget", async () => {
  const pages = await createSqliteMediaIndex(
    open().driver,
    PAGE_IMAGE_CACHE_LIMITS,
  );
  const covers = await createSqliteMediaIndex(open().driver);
  const large = entry({ bytes: MEDIA_CACHE_LIMITS.maxEntryBytes + 1 });
  expect(await covers.commit(large, 0, 100)).toBe("rejected");
  expect(await pages.commit(large, 0, 100)).toBe("stored");
  for (
    let index = 2;
    index <= PAGE_IMAGE_CACHE_LIMITS.maxEntries + 1;
    index++
  ) {
    expect(
      await pages.commit(
        entry({
          key: key(index),
          fileId: fileId(index),
          accessedAt: 100 + index,
        }),
        0,
        100 + index,
      ),
    ).toBe("stored");
  }
  expect((await pages.usage()).entries).toBe(
    PAGE_IMAGE_CACHE_LIMITS.maxEntries,
  );
  expect((await pages.read(large.scope, large.key, 500)).entry).toBeNull();
  expect((await covers.usage()).entries).toBe(0);
  await pages.invalidate(large.scope);
  const big = PAGE_IMAGE_CACHE_LIMITS.maxEntryBytes;
  for (let index = 1; index <= 18; index++) {
    await pages.commit(
      entry({
        key: key(index),
        fileId: fileId(index),
        bytes: big,
        accessedAt: 100 + index,
      }),
      1,
      100 + index,
    );
  }
  expect((await pages.usage()).bytes).toBe(PAGE_IMAGE_CACHE_LIMITS.maxBytes);
  expect((await pages.usage()).entries).toBe(16);
});
function filesHarness() {
  const data = new Map<string, Uint8Array>();
  let seq = 100;
  const release = vi.fn();
  const files: MediaFiles = {
    matches: async (id, bytes) => {
      const stored = data.get(id);
      return (
        stored?.length === bytes.length &&
        stored.every((byte, i) => byte === bytes[i])
      );
    },
    publish: vi.fn(async (bytes) => {
      const id = fileId(seq++);
      data.set(id, bytes);
      return id;
    }),
    open: vi.fn(async (id) =>
      data.has(id)
        ? {
            uri: `file:///private-cache/${id}`,
            bytes: data.get(id)!.byteLength,
            release,
          }
        : null,
    ),
    remove: vi.fn(async (id) => {
      data.delete(id);
    }),
    list: async () => [...data.keys()],
  };
  return { files, data, release };
}

it("persists media validators and durable clear generations, rejecting late writes", async () => {
  const { driver, database } = open();
  const index = await createSqliteMediaIndex(driver);
  expect(await index.commit(entry(), 0, 100)).toBe("stored");
  expect(await index.read("account-a", key(1), 101)).toMatchObject({
    generation: 0,
    entry: { fileId: fileId(1), etag: '"v1"' },
  });
  await index.invalidate("account-a");
  const reopened = await createSqliteMediaIndex(driver);
  expect(await reopened.commit(entry(), 0, 101)).toBe("obsolete");
  expect(await reopened.read("account-a", key(1), 101)).toEqual({
    generation: 1,
    entry: null,
  });
  expect(database.prepare("PRAGMA integrity_check").get()).toEqual({
    integrity_check: "ok",
  });
});

it("reads a healthy entry and its resource fence in one standalone statement", async () => {
  const { driver } = open();
  const index = await createSqliteMediaIndex(driver);
  await index.invalidate("account-a", key(1));
  await index.commit(entry(), 1, 100);
  const transaction = vi.spyOn(driver, "transaction");
  const statement = vi.spyOn(driver, "all");
  expect(await index.read("account-a", key(1), 200)).toEqual({
    generation: 1,
    entry: { ...entry(), accessedAt: 200, lastModified: null },
  });
  expect(statement).toHaveBeenCalledOnce();
  expect(transaction).not.toHaveBeenCalled();
});

it("reads an absent entry and its current resource fence without an explicit transaction", async () => {
  const { driver } = open();
  const index = await createSqliteMediaIndex(driver);
  await index.invalidate("account-a", key(1));
  const transaction = vi.spyOn(driver, "transaction");
  const statement = vi.spyOn(driver, "all");
  expect(await index.read("account-a", key(1), 200)).toEqual({
    generation: 1,
    entry: null,
  });
  expect(statement).toHaveBeenCalledTimes(2);
  expect(transaction).not.toHaveBeenCalled();
});

it("does not publish an old miss when an entry and new fence arrive between statements", async () => {
  const { driver } = open();
  const index = await createSqliteMediaIndex(driver);
  await index.read("account-a", key(2), 100);
  const all = driver.all.bind(driver);
  vi.spyOn(driver, "all").mockImplementationOnce(
    async <T>(sql: string, args?: readonly (string | number | null)[]) => {
      const rows = await all<T>(sql, args);
      await index.invalidate("account-a", key(1));
      await index.commit(entry({ etag: '"new"' }), 1, 100);
      return rows;
    },
  );
  expect(await index.read("account-a", key(1), 200)).toEqual({
    generation: 1,
    entry: {
      ...entry({ etag: '"new"' }),
      accessedAt: 200,
      lastModified: null,
    },
  });
});

it("does not turn a corrupt access timestamp into a healthy hit", async () => {
  const { driver, database } = open();
  const index = await createSqliteMediaIndex(driver);
  await index.commit(entry(), 0, 100);
  database.exec("UPDATE media_entries SET accessedAt = -1");
  expect(await index.read("account-a", key(1), 200)).toEqual({
    generation: 0,
    entry: null,
  });
  expect(await index.usage()).toEqual({ entries: 0, bytes: 0 });
});

it("refuses business/JSON databases and rebuilds only its own cache schema", async () => {
  const other = open();
  other.database.exec("CREATE TABLE users(id INTEGER)");
  await expect(createSqliteMediaIndex(other.driver)).rejects.toThrow(
    "Not a media cache index",
  );
  expect(
    other.database.prepare("SELECT COUNT(*) AS count FROM users").get(),
  ).toEqual({ count: 0 });
  const own = open();
  const index = await createSqliteMediaIndex(own.driver);
  await index.read("pending-first-download", key(2), 100);
  await index.invalidate("removed-account");
  await index.commit(entry(), 0, 100);
  own.database.exec("PRAGMA user_version = 0");
  const rebuilt = await createSqliteMediaIndex(own.driver);
  expect(await rebuilt.usage()).toEqual({ bytes: 0, entries: 0 });
  expect(
    await rebuilt.commit(entry({ scope: "pending-first-download" }), 0, 100),
  ).toBe("obsolete");
  expect(await rebuilt.read("removed-account", key(1), 100)).toEqual({
    generation: 2,
    entry: null,
  });
  expect(own.database.prepare("PRAGMA application_id").get()).toEqual({
    application_id: MEDIA_INDEX_APPLICATION_ID,
  });
});

it("enforces the binary byte budget across all accounts, not JSON payload size", async () => {
  const index = await createSqliteMediaIndex(open().driver);
  for (let i = 1; i <= 20; i++)
    await index.commit(
      entry({
        key: key(i),
        fileId: fileId(i),
        scope: i < 10 ? "account-a" : "account-b",
        bytes: MEDIA_CACHE_LIMITS.maxEntryBytes,
        accessedAt: 100 + i,
      }),
      0,
      200,
    );
  expect(await index.usage()).toEqual({
    entries: 16,
    bytes: MEDIA_CACHE_LIMITS.maxBytes,
  });
  expect((await index.read("account-a", key(1), 201)).entry).toBeNull();
  expect((await index.read("account-b", key(20), 201)).entry).not.toBeNull();
  expect(
    await index.commit(
      entry({ key: key(21), bytes: MEDIA_CACHE_LIMITS.maxEntryBytes + 1 }),
      0,
      200,
    ),
  ).toBe("rejected");
});

it("fences only the invalidated resource across reopen, then fences every account writer on clear", async () => {
  const { driver } = open();
  const index = await createSqliteMediaIndex(driver);
  const sibling = entry({ key: key(2), fileId: fileId(2) });
  const absent = entry({ key: key(3), fileId: fileId(3) });
  const foreign = entry({ scope: "account-b", fileId: fileId(4) });
  await index.commit(entry(), 0, 100);
  await index.commit(sibling, 0, 100);
  await index.commit(foreign, 0, 100);
  await index.invalidate("account-a", key(1));
  await index.invalidate("account-a", absent.key);
  const reopened = await createSqliteMediaIndex(driver);
  expect(await reopened.read("account-a", key(1), 101)).toEqual({
    generation: 1,
    entry: null,
  });
  expect(await reopened.commit(entry(), 0, 101)).toBe("obsolete");
  expect(await reopened.commit(absent, 0, 101)).toBe("obsolete");
  expect(await reopened.commit(sibling, 0, 101)).toBe("stored");
  expect(await reopened.commit(foreign, 0, 101)).toBe("stored");
  expect(await reopened.commit(absent, 2, 101)).toBe("stored");
  await reopened.invalidate("account-a");
  expect(await reopened.commit(absent, 2, 101)).toBe("obsolete");
  expect(await reopened.commit(sibling, 0, 101)).toBe("obsolete");
  expect(await reopened.read("account-a", key(1), 101)).toEqual({
    generation: 3,
    entry: null,
  });
  expect(await reopened.commit(entry(), 3, 101)).toBe("stored");
  await reopened.invalidate("account-a", sibling.key);
  expect(await reopened.commit(sibling, 3, 101)).toBe("obsolete");
  expect(await reopened.commit(entry(), 3, 101)).toBe("stored");
  expect(
    (await reopened.read(foreign.scope, foreign.key, 101)).entry,
  ).not.toBeNull();
});

it("publishes complete files before indexing and repairs only owned orphan/staging files", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(100);
  const index = await createSqliteMediaIndex(open().driver);
  const { files, data } = filesHarness();
  data.set(`${fileId(7)}.tmp`, png);
  data.set(fileId(8), png);
  data.set("user-audio.mp3", png);
  const storage = createFileMediaStorage(index, files);
  expect(await storage.commit(entry(), png, 0, 100)).toBe("stored");
  const read = await storage.read("account-a", key(1), 100);
  expect(read.file?.uri).toContain(read.entry!.fileId);
  expect(data.size).toBe(2);
  expect(data.has("user-audio.mp3")).toBe(true);
  read.file?.release();
  await storage.invalidate("account-a");
  expect([...data.keys()]).toEqual(["user-audio.mp3"]);
  expect(await storage.commit(entry(), png, 0, 100)).toBe("obsolete");
  expect([...data.keys()]).toEqual(["user-audio.mp3"]);
});

it("treats missing or truncated files as misses, and never accepts missing-file 304", async () => {
  const index = await createSqliteMediaIndex(open().driver);
  const { files, data } = filesHarness();
  const storage = createFileMediaStorage(index, files);
  await storage.commit(entry(), png, 0, 100);
  const snapshot = await storage.read("account-a", key(1), 100);
  data.set(snapshot.entry!.fileId, new Uint8Array(1));
  expect((await storage.read("account-a", key(1), 100)).entry).toBeNull();
  data.clear();
  expect((await storage.read("account-a", key(1), 100)).file).toBeNull();
  expect(await storage.revalidate(snapshot.entry!, 0, 100)).toBe("rejected");
});

it.each([
  "same",
  "changed",
  "missing",
  "corrupt",
  "other-key",
  "other-scope",
  "expired",
  "obsolete",
])(
  "preserves file identity only for unchanged eligible bytes of the exact entity: %s",
  async (scenario) => {
    const index = await createSqliteMediaIndex(open().driver);
    const { files, data } = filesHarness();
    const storage = createFileMediaStorage(index, files);
    await storage.commit(entry(), png, 0, 100);
    const before = await storage.read("account-a", key(1), 100);
    const oldId = before.entry!.fileId;
    before.file?.release();
    const bytes = new Uint8Array(png);
    if (scenario === "changed") bytes[bytes.length - 1] = 1;
    if (scenario === "missing") data.delete(oldId);
    if (scenario === "corrupt") data.set(oldId, new Uint8Array(png.length));
    if (scenario === "obsolete") await storage.invalidate("account-a");
    const now = scenario === "expired" ? 10_001 : 200;
    const next = entry({
      scope: scenario === "other-scope" ? "account-b" : "account-a",
      key: scenario === "other-key" ? key(2) : key(1),
      validatedAt: now,
      accessedAt: now,
      retainUntil: now + 10_000,
    });
    expect(await storage.commit(next, bytes, 0, now)).toBe(
      scenario === "obsolete" ? "obsolete" : "stored",
    );
    const after = await storage.read(next.scope, next.key, now);
    try {
      if (scenario === "obsolete") {
        expect(after.entry).toBeNull();
        return;
      }
      expect(after.entry?.validatedAt).toBe(now);
      if (scenario === "same") {
        expect(after.entry?.fileId).toBe(oldId);
        expect(after.file?.uri).toBe(before.file?.uri);
        expect(files.publish).toHaveBeenCalledOnce();
      } else expect(after.entry?.fileId).not.toBe(oldId);
      expect(data.get(after.entry!.fileId)).toEqual(bytes);
    } finally {
      after.file?.release();
    }
  },
);

it("stops new writes when orphan removal fails instead of exceeding the file budget", async () => {
  const index = await createSqliteMediaIndex(open().driver);
  const { files, data } = filesHarness();
  data.set(fileId(2), png);
  vi.mocked(files.remove).mockRejectedValue(
    new Error("private filesystem failure"),
  );
  const storage = createFileMediaStorage(index, files);
  await expect(storage.commit(entry(), png, 0, 100)).rejects.toThrow();
  expect(files.publish).not.toHaveBeenCalled();
  expect(await index.usage()).toEqual({ entries: 0, bytes: 0 });
});

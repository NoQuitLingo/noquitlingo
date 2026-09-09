import { afterEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSqliteCacheStorage,
  type CacheSqlDatabase,
} from "./sqliteStorage";
import { CLIENT_CACHE_LIMITS, CLIENT_CACHE_STORAGE_VERSION } from "./policies";
import { createCacheKey, utf8ByteLength } from "./identity";
import type { CacheDomain, CacheEntry } from "./types";

const databases: DatabaseSync[] = [];
const directories: string[] = [];
function open(path = ":memory:") {
  const sqlite = new DatabaseSync(path);
  databases.push(sqlite);
  sqlite.exec(
    "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000",
  );
  let tail: Promise<unknown> = Promise.resolve();
  const connection = {
    async run(sql: string, values: readonly (string | number | null)[] = []) {
      sqlite.prepare(sql).run(...values);
    },
    async all<T>(
      sql: string,
      values: readonly (string | number | null)[] = [],
    ) {
      return sqlite.prepare(sql).all(...values) as T[];
    },
  };
  const driver: CacheSqlDatabase = {
    ...connection,
    transaction<T>(work: Parameters<CacheSqlDatabase["transaction"]>[0]) {
      const task = tail.then(async () => {
        sqlite.exec("BEGIN IMMEDIATE");
        try {
          const result = await work(connection);
          sqlite.exec("COMMIT");
          return result as T;
        } catch (error) {
          sqlite.exec("ROLLBACK");
          throw error;
        }
      });
      tail = task.catch(() => undefined);
      return task;
    },
  };
  return { driver, sqlite };
}
function entry(overrides: Partial<CacheEntry> = {}): CacheEntry {
  const payload = JSON.stringify({ title: "cached 中🙂" });
  return {
    schema: 1,
    scope: "account-a",
    key: "resource",
    domain: "navigation",
    representation: "summary-v1",
    payload,
    bytes: utf8ByteLength(payload),
    validatedAt: 100,
    accessedAt: 100,
    retainUntil: 10_000,
    etag: '"revision-a"',
    ...overrides,
  };
}

afterEach(() => {
  for (const database of databases.splice(0)) {
    if (database.isOpen) database.close();
  }
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe("real SQLite client cache storage", () => {
  it("filters usage by exact scope and domain sets without changing stored data", async () => {
    const { driver } = open();
    const storage = await createSqliteCacheStorage(driver);
    for (const row of [
      entry(),
      entry({ key: "ocr", domain: "ocr-result" }),
      entry({ scope: "account-b" }),
    ]) {
      expect(
        await storage.commit(row, 0, CLIENT_CACHE_LIMITS, 100),
      ).toMatchObject({ status: "stored" });
    }
    const bytes = entry().bytes;
    expect(await storage.usage()).toEqual({ entries: 3, bytes: bytes * 3 });
    expect(await storage.usage("account-a")).toEqual({
      entries: 2,
      bytes: bytes * 2,
    });
    expect(await storage.usage(undefined, ["navigation"])).toEqual({
      entries: 2,
      bytes: bytes * 2,
    });
    expect(
      await storage.usage("account-a", ["navigation", "ocr-result"]),
    ).toEqual({ entries: 2, bytes: bytes * 2 });
    expect(
      await storage.usage("account-a", ["ocr-result", "ocr-result"]),
    ).toEqual({ entries: 1, bytes });
    expect(await storage.usage("account-a", ["dictionary"])).toEqual({
      entries: 0,
      bytes: 0,
    });
    expect(await storage.usage(undefined, [])).toEqual({
      entries: 0,
      bytes: 0,
    });
    expect(await storage.usage("account-a", [])).toEqual({
      entries: 0,
      bytes: 0,
    });
    expect(await storage.usage("account-a' OR 1=1 --")).toEqual({
      entries: 0,
      bytes: 0,
    });
    expect(
      await storage.usage(undefined, ["navigation') OR 1=1 --" as CacheDomain]),
    ).toEqual({ entries: 0, bytes: 0 });
    const before = storage.usage("account-a", ["ocr-result"]);
    const clear = storage.invalidate("account-a", ["ocr-result"]);
    const after = storage.usage("account-a", ["ocr-result"]);
    expect(await before).toEqual({ entries: 1, bytes });
    await clear;
    expect(await after).toEqual({ entries: 0, bytes: 0 });
    expect(await storage.usage(undefined, ["navigation"])).toEqual({
      entries: 2,
      bytes: bytes * 2,
    });
  });
  it("persists per-domain fences across owners without letting an unrelated mutation retire a player write", async () => {
    const { driver } = open();
    const first = await createSqliteCacheStorage(driver);
    const peer = await createSqliteCacheStorage(driver);
    const key = createCacheKey({
      domain: "player-core",
      id: "book",
      representation: "player-core-v1",
    });
    const row = entry({ key, domain: "player-core" });
    const before = await first.read(row.scope, key, 100);
    await peer.invalidate(row.scope, ["statistics"]);
    expect(
      await first.commit(row, before.generation, CLIENT_CACHE_LIMITS, 100),
    ).toMatchObject({ status: "stored" });
    await peer.invalidate(row.scope, ["player-core"]);
    expect(
      await first.commit(row, before.generation, CLIENT_CACHE_LIMITS, 100),
    ).toMatchObject({ status: "obsolete" });
    const fresh = await first.read(row.scope, key, 100);
    await peer.invalidate(row.scope);
    expect(
      await first.commit(row, fresh.generation, CLIENT_CACHE_LIMITS, 100),
    ).toMatchObject({ status: "obsolete" });
  });
  it("reopens a disk database with payload, validators and scope generation intact", async () => {
    const directory = mkdtempSync(join(tmpdir(), "lumora-client-cache-test-"));
    directories.push(directory);
    const path = join(directory, "cache.sqlite");
    const first = open(path);
    const storage = await createSqliteCacheStorage(first.driver);
    await storage.commit(entry(), 0, CLIENT_CACHE_LIMITS, 100);
    await storage.invalidate("removed-account");
    first.sqlite.close();
    const second = open(path);
    const reopened = await createSqliteCacheStorage(second.driver);
    expect(await reopened.read("account-a", "resource", 200)).toMatchObject({
      generation: 0,
      entry: {
        payload: entry().payload,
        etag: '"revision-a"',
        accessedAt: 200,
      },
    });
    expect(await reopened.read("removed-account", "resource", 200)).toEqual({
      generation: 1,
      entry: null,
    });
    expect(second.sqlite.prepare("PRAGMA integrity_check").get()).toEqual({
      integrity_check: "ok",
    });
    expect(second.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("invalidates selected domains atomically and fences older writers", async () => {
    const { driver } = open();
    const storage = await createSqliteCacheStorage(driver);
    await storage.commit(entry(), 0, CLIENT_CACHE_LIMITS, 100);
    await storage.commit(
      entry({ key: "stats", domain: "statistics" }),
      0,
      CLIENT_CACHE_LIMITS,
      100,
    );
    await storage.commit(
      entry({ scope: "account-b" }),
      0,
      CLIENT_CACHE_LIMITS,
      100,
    );
    await storage.invalidate("account-a", ["navigation"]);
    expect(
      await storage.commit(entry(), 0, CLIENT_CACHE_LIMITS, 200),
    ).toMatchObject({ status: "obsolete" });
    expect((await storage.read("account-a", "resource", 200)).entry).toBeNull();
    expect(
      (await storage.read("account-a", "stats", 200)).entry,
    ).not.toBeNull();
    expect(
      (await storage.read("account-b", "resource", 200)).entry,
    ).not.toBeNull();
    expect(await storage.usage("account-a")).toEqual({
      entries: 1,
      bytes: entry().bytes,
    });
  });

  it("bounds byte/count/domain retention across all accounts", async () => {
    const { driver } = open();
    const storage = await createSqliteCacheStorage(driver);
    const limits = {
      ...CLIENT_CACHE_LIMITS,
      domains: {
        ...CLIENT_CACHE_LIMITS.domains,
        navigation: {
          ...CLIENT_CACHE_LIMITS.domains.navigation,
          maxEntries: 2,
        },
      },
    };
    await storage.commit(entry({ scope: "a", accessedAt: 1 }), 0, limits, 100);
    await storage.commit(entry({ scope: "b", accessedAt: 2 }), 0, limits, 100);
    const result = await storage.commit(
      entry({ scope: "c", accessedAt: 3 }),
      0,
      limits,
      100,
    );
    expect(result).toEqual({ status: "stored", evicted: 1 });
    expect((await storage.usage()).entries).toBe(2);
    expect((await storage.read("a", "resource", 100)).entry).toBeNull();
    const rejected = await storage.commit(
      entry({ key: "oversized", bytes: 1 }),
      0,
      limits,
      100,
    );
    expect(rejected.status).toBe("rejected");
    await storage.commit(
      entry({ key: "new", retainUntil: 30_000 }),
      0,
      limits,
      15_000,
    );
    expect((await storage.usage()).entries).toBe(1);
  });

  it("rebuilds only owned read data and preserves old-writer tombstones", async () => {
    const { driver, sqlite } = open();
    let storage = await createSqliteCacheStorage(driver);
    await storage.commit(entry(), 0, CLIENT_CACHE_LIMITS, 100);
    sqlite.exec("PRAGMA user_version = 99");
    storage = await createSqliteCacheStorage(driver);
    expect(await storage.read("account-a", "resource", 100)).toEqual({
      generation: 1,
      entry: null,
    });
    expect(
      await storage.commit(entry(), 0, CLIENT_CACHE_LIMITS, 100),
    ).toMatchObject({ status: "obsolete" });
  });

  it("refuses to initialize or erase a business/profile database", async () => {
    const { driver, sqlite } = open();
    sqlite.exec(
      "CREATE TABLE local_profiles (id TEXT PRIMARY KEY); INSERT INTO local_profiles VALUES ('keep-me')",
    );
    await expect(createSqliteCacheStorage(driver)).rejects.toThrow(
      "Not a client cache database",
    );
    expect(sqlite.prepare("SELECT id FROM local_profiles").all()).toEqual([
      { id: "keep-me" },
    ]);
  });

  it("atomically replaces a page family, rejects late tails and preserves revision fences through clear/reopen", async () => {
    const { driver, sqlite } = open();
    let storage = await createSqliteCacheStorage(driver);
    const head = entry({ key: "head", pageFamily: "head", pageIndex: 0 });
    expect(
      await storage.commit(head, 0, CLIENT_CACHE_LIMITS, 100),
    ).toMatchObject({ status: "stored", pageRevision: 1 });
    const tail = entry({
      key: "tail",
      pageFamily: "head",
      pageIndex: 1,
      pageRevision: 1,
    });
    await storage.commit(tail, 0, CLIENT_CACHE_LIMITS, 100);
    expect(
      await storage.commit(head, 0, CLIENT_CACHE_LIMITS, 101),
    ).toMatchObject({ pageRevision: 1 });
    expect((await storage.usage()).entries).toBe(2);
    const nextHead = { ...head, payload: '{"ids":["new"]}', bytes: 15 };
    nextHead.bytes = utf8ByteLength(nextHead.payload);
    expect(
      await storage.commit(nextHead, 0, CLIENT_CACHE_LIMITS, 102),
    ).toMatchObject({ status: "stored", pageRevision: 2, evicted: 1 });
    expect((await storage.read("account-a", "tail", 102)).entry).toBeNull();
    expect(
      await storage.commit(tail, 0, CLIENT_CACHE_LIMITS, 102),
    ).toMatchObject({ status: "obsolete" });
    expect(
      await storage.commit(
        { ...tail, pageIndex: 3, pageRevision: 2 },
        0,
        CLIENT_CACHE_LIMITS,
        102,
      ),
    ).toMatchObject({ status: "rejected" });
    await storage.invalidate("account-a");
    storage = await createSqliteCacheStorage(driver);
    expect(
      await storage.commit(head, 1, CLIENT_CACHE_LIMITS, 103),
    ).toMatchObject({ pageRevision: 3 });
    expect(
      await storage.commit(tail, 1, CLIENT_CACHE_LIMITS, 103),
    ).toMatchObject({ status: "obsolete" });
    expect(sqlite.prepare("PRAGMA integrity_check").get()).toEqual({
      integrity_check: "ok",
    });
  });

  it("discards changed middle pages atomically and never reuses their head fence after reopen", async () => {
    const { driver } = open();
    let storage = await createSqliteCacheStorage(driver);
    const head = entry({ key: "head", pageFamily: "head", pageIndex: 0 });
    await storage.commit(head, 0, CLIENT_CACHE_LIMITS, 100);
    const middle = entry({
      key: "middle",
      pageFamily: "head",
      pageIndex: 1,
      pageRevision: 1,
    });
    const tail = { ...middle, key: "tail", pageIndex: 2 };
    await storage.commit(middle, 0, CLIENT_CACHE_LIMITS, 100);
    await storage.commit(tail, 0, CLIENT_CACHE_LIMITS, 100);
    const payload = '{"ids":["changed"]}';
    expect(
      await storage.commit(
        { ...middle, payload, bytes: utf8ByteLength(payload) },
        0,
        CLIENT_CACHE_LIMITS,
        101,
      ),
    ).toEqual({ status: "rejected", evicted: 3 });
    expect((await storage.usage()).entries).toBe(0);
    expect(
      await storage.commit(tail, 0, CLIENT_CACHE_LIMITS, 101),
    ).toMatchObject({ status: "obsolete" });
    storage = await createSqliteCacheStorage(driver);
    expect(
      await storage.commit(head, 0, CLIENT_CACHE_LIMITS, 102),
    ).toMatchObject({ pageRevision: 2 });
    expect(
      await storage.commit(tail, 0, CLIENT_CACHE_LIMITS, 102),
    ).toMatchObject({ status: "obsolete" });
  });

  it("upgrades the initial cache schema without losing removed-account generations", async () => {
    const { driver, sqlite } = open();
    sqlite.exec(`PRAGMA application_id = 1280066376;
      PRAGMA user_version = 1;
      CREATE TABLE cache_scopes (scope TEXT PRIMARY KEY, generation INTEGER NOT NULL);
      INSERT INTO cache_scopes VALUES ('removed-account', 7);
      CREATE TABLE cache_entries (payload TEXT);
      INSERT INTO cache_entries VALUES ('old cache');`);
    const storage = await createSqliteCacheStorage(driver);
    expect(await storage.read("removed-account", "key", 100)).toEqual({
      generation: 8,
      entry: null,
    });
    expect((await storage.usage()).entries).toBe(0);
    expect(sqlite.prepare("PRAGMA user_version").get()).toEqual({
      user_version: CLIENT_CACHE_STORAGE_VERSION,
    });
  });

  it("rolls back an interrupted write and keeps later transactions usable", async () => {
    const { driver, sqlite } = open();
    const storage = await createSqliteCacheStorage(driver);
    await storage.commit(entry(), 0, CLIENT_CACHE_LIMITS, 100);
    sqlite.exec(
      "CREATE TRIGGER interrupt_cache_write BEFORE INSERT ON cache_entries BEGIN SELECT RAISE(ABORT, 'injected failure'); END",
    );
    await expect(
      storage.commit(
        entry({ payload: '"replacement"', bytes: 13 }),
        0,
        CLIENT_CACHE_LIMITS,
        100,
      ),
    ).rejects.toThrow();
    expect(
      (await storage.read("account-a", "resource", 100)).entry?.payload,
    ).toBe(entry().payload);
    sqlite.exec("DROP TRIGGER interrupt_cache_write");
    expect(
      await storage.commit(
        entry({ key: "second" }),
        0,
        CLIENT_CACHE_LIMITS,
        100,
      ),
    ).toMatchObject({ status: "stored" });
    expect(sqlite.prepare("PRAGMA integrity_check").get()).toEqual({
      integrity_check: "ok",
    });
  });
});

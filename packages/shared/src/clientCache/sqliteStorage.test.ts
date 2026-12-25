import { afterEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSqliteCacheStorage,
  type CacheSqlConnection,
  type CacheSqlDatabase,
} from "./sqliteStorage";
import { CLIENT_CACHE_LIMITS, CLIENT_CACHE_STORAGE_VERSION } from "./policies";
import { createCacheKey, createCacheScope, utf8ByteLength } from "./identity";
import type { CacheDomain, CacheEntry, CacheResource } from "./types";
import { ClientReadCache } from "./clientReadCache";
import { CacheReadError } from "./errors";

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

/** Model a native string boundary while retaining real SQLite transactions. */
function mapStringBindings(
  driver: CacheSqlDatabase,
  convert: (value: string) => string,
): CacheSqlDatabase {
  const connection = (tx: CacheSqlConnection): CacheSqlConnection => ({
    run: (sql, values = []) =>
      tx.run(
        sql,
        values.map((value) =>
          typeof value === "string" ? convert(value) : value,
        ),
      ),
    all: (sql, values = []) =>
      tx.all(
        sql,
        values.map((value) =>
          typeof value === "string" ? convert(value) : value,
        ),
      ),
  });
  return {
    ...connection(driver),
    transaction: (work) => driver.transaction((tx) => work(connection(tx))),
  };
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
  it("preserves revision content on refresh while fencing old writers and removing temporary rows", async () => {
    const storage = await createSqliteCacheStorage(open().driver);
    const etag = `"${"a".repeat(64)}"`;
    const retained = entry({
      key: "retained",
      etag,
      retainUntil: 100,
      retention: {
        kind: "revision",
        key: "fixture/chapter",
        revision: "r1",
        etag,
      },
    });
    const temporary = entry({ key: "temporary" });
    const before = await storage.read(retained.scope, retained.key, 100);
    expect(
      (
        await storage.commit(
          retained,
          before.generation,
          CLIENT_CACHE_LIMITS,
          100,
        )
      ).status,
    ).toBe("stored");
    expect(
      (
        await storage.commit(
          temporary,
          before.generation,
          CLIENT_CACHE_LIMITS,
          100,
        )
      ).status,
    ).toBe("stored");
    await storage.invalidate(
      retained.scope,
      [retained.domain],
      undefined,
      "refresh",
    );
    expect(
      (await storage.read(retained.scope, retained.key, 200)).entry,
    ).toMatchObject({
      validatedAt: 100,
      retention: retained.retention,
      needsRevalidation: true,
    });
    expect(
      (await storage.read(temporary.scope, temporary.key, 200)).entry,
    ).toBeNull();
    expect(
      (
        await storage.commit(
          retained,
          before.generation,
          CLIENT_CACHE_LIMITS,
          200,
        )
      ).status,
    ).toBe("obsolete");
    await storage.invalidate(
      retained.scope,
      [retained.domain],
      "forbidden",
      "refresh",
    );
    expect(
      (await storage.read(retained.scope, retained.key, 200)).entry,
    ).toBeNull();
  });

  it.each(["not-modified", "modified"] as const)(
    "reopens refreshed fresh content as stale until %s validation commits",
    async (status) => {
      const scope = createCacheScope("https://backend.test", "alice");
      const directory = mkdtempSync(
        join(tmpdir(), "noquitlingo-client-cache-refresh-"),
      );
      directories.push(directory);
      const path = join(directory, "cache.sqlite");
      const first = open(path);
      let storage = await createSqliteCacheStorage(first.driver);
      const revision = "a".repeat(64);
      const etag = `"${"b".repeat(64)}"`;
      let now = 1000;
      const retention = {
        kind: "revision" as const,
        key: "fixture/chapter",
        revision,
        etag,
      };
      const fetch = vi
        .fn<CacheResource<{ revision: string }>["fetch"]>()
        .mockResolvedValue({
          status: "modified",
          data: { revision },
          etag,
          retention,
        });
      const resource: CacheResource<{ revision: string }> = {
        domain: "reading-core",
        id: "chapter",
        representation: "refresh-test-v1",
        fetch,
        validate: (value): value is { revision: string } =>
          !!value &&
          typeof value === "object" &&
          (value as { revision?: unknown }).revision === revision,
      };
      let cache = new ClientReadCache(storage, { now: () => now });
      cache.setScope(scope);
      const signal = new AbortController().signal;
      try {
        await cache.prefetch(resource, { signal });
        const original = await storage.read(
          scope,
          createCacheKey(resource),
          now,
        );
        expect(await cache.read(resource)).toMatchObject({
          stale: false,
          updatedAt: 1000,
        });
        now = 2000;
        await cache.refresh([resource.domain]);
        cache.dispose();
        first.sqlite.close();
        const second = open(path);
        storage = await createSqliteCacheStorage(second.driver);
        cache = new ClientReadCache(storage, { now: () => now });
        cache.setScope(scope);
        expect(await cache.read(resource, { cacheOnly: true })).toMatchObject({
          stale: true,
          updatedAt: 1000,
          source: "disk",
        });
        expect(fetch).toHaveBeenCalledTimes(1);
        fetch.mockRejectedValue(new CacheReadError("unavailable"));
        expect(await cache.read(resource)).toMatchObject({
          stale: true,
          refreshFailed: true,
          updatedAt: 1000,
        });
        expect(fetch.mock.calls.at(-1)?.[0].validators).toMatchObject({
          etag,
          retention,
        });
        expect(
          (await storage.read(scope, createCacheKey(resource), now)).entry,
        ).toMatchObject({
          payload: original.entry!.payload,
          etag,
          retention,
          validatedAt: 1000,
          retainUntil: 1000,
          needsRevalidation: true,
        });
        expect(
          (
            await storage.commit(
              original.entry!,
              original.generation,
              CLIENT_CACHE_LIMITS,
              now,
            )
          ).status,
        ).toBe("obsolete");
        fetch.mockResolvedValue(
          status === "not-modified"
            ? { status, etag, retention }
            : { status, data: { revision }, etag, retention },
        );
        expect(await cache.prefetch(resource, { signal })).toMatchObject({
          stale: false,
          updatedAt: 2000,
        });
        expect(
          (await storage.read(scope, createCacheKey(resource), now)).entry
            ?.needsRevalidation,
        ).not.toBe(true);
        expect(
          second.sqlite
            .prepare("SELECT needsRevalidation FROM cache_entries")
            .get(),
        ).toEqual({ needsRevalidation: 0 });
        const calls = fetch.mock.calls.length;
        expect(await cache.read(resource)).toMatchObject({
          stale: false,
          source: "disk",
          updatedAt: 2000,
        });
        expect(fetch).toHaveBeenCalledTimes(calls);
        await cache.refresh([resource.domain]);
        fetch.mockRejectedValue(new CacheReadError("forbidden"));
        await expect(cache.read(resource)).rejects.toMatchObject({
          code: "forbidden",
        });
        expect(
          (await storage.read(scope, createCacheKey(resource), now)).entry,
        ).toBeNull();
      } finally {
        cache.dispose();
      }
    },
  );

  it("adds the refresh marker to the legacy schema without changing rows, timestamps or generations", async () => {
    const directory = mkdtempSync(
      join(tmpdir(), "noquitlingo-client-cache-migration-"),
    );
    directories.push(directory);
    const path = join(directory, "cache.sqlite");
    const first = open(path);
    let storage = await createSqliteCacheStorage(first.driver);
    const etag = `"${"a".repeat(64)}"`;
    const retained = entry({
      etag,
      retainUntil: 100,
      retention: {
        kind: "revision",
        key: "fixture/chapter",
        revision: "r1",
        etag,
      },
    });
    expect(
      (await storage.commit(retained, 0, CLIENT_CACHE_LIMITS, 100)).status,
    ).toBe("stored");
    // Recreate the current-version schema from before the optional marker existed.
    first.sqlite.exec(
      "ALTER TABLE cache_entries DROP COLUMN needsRevalidation",
    );
    const before = first.sqlite.prepare("SELECT * FROM cache_entries").get();
    const scopes = first.sqlite
      .prepare("SELECT * FROM cache_scopes ORDER BY scope")
      .all();
    first.sqlite.close();
    const second = open(path);
    storage = await createSqliteCacheStorage(second.driver);
    expect(second.sqlite.prepare("SELECT * FROM cache_entries").get()).toEqual({
      ...before,
      needsRevalidation: 0,
    });
    expect(
      second.sqlite.prepare("SELECT * FROM cache_scopes ORDER BY scope").all(),
    ).toEqual(scopes);
    expect(second.sqlite.prepare("PRAGMA user_version").get()).toEqual({
      user_version: CLIENT_CACHE_STORAGE_VERSION,
    });
    expect(
      (await storage.read(retained.scope, retained.key, 100)).entry,
    ).toMatchObject({
      retention: retained.retention,
      validatedAt: 100,
      retainUntil: 100,
    });
    expect(
      (await storage.read(retained.scope, retained.key, 100)).entry,
    ).not.toHaveProperty("needsRevalidation");
    await createSqliteCacheStorage(second.driver);
    expect(
      second.sqlite
        .prepare("SELECT needsRevalidation FROM cache_entries")
        .get(),
    ).toEqual({ needsRevalidation: 0 });
  });

  it("removes malformed or ETag-conflicting retention during refresh without loading payloads", async () => {
    const { driver, sqlite } = open();
    const statements: string[] = [];
    const observed: CacheSqlDatabase = {
      ...driver,
      transaction: (work) =>
        driver.transaction((connection) =>
          work({
            run: (sql, values) => {
              statements.push(sql);
              return connection.run(sql, values);
            },
            all: (sql, values) => {
              statements.push(sql);
              return connection.all(sql, values);
            },
          }),
        ),
    };
    const storage = await createSqliteCacheStorage(observed);
    const etag = `"${"a".repeat(64)}"`;
    const retained = entry({
      key: "valid",
      etag,
      retainUntil: 100,
      retention: {
        kind: "revision",
        key: "fixture/chapter",
        revision: "r1",
        etag,
      },
    });
    for (const key of ["valid", "json", "shape", "etag", "temporary"])
      await storage.commit({ ...retained, key }, 0, CLIENT_CACHE_LIMITS, 100);
    sqlite
      .prepare("UPDATE cache_entries SET retention = ? WHERE key = ?")
      .run("{broken", "json");
    sqlite
      .prepare("UPDATE cache_entries SET retention = ? WHERE key = ?")
      .run("{}", "shape");
    sqlite
      .prepare("UPDATE cache_entries SET etag = ? WHERE key = ?")
      .run('"conflicting"', "etag");
    sqlite
      .prepare("UPDATE cache_entries SET retention = NULL WHERE key = ?")
      .run("temporary");
    statements.length = 0;
    await storage.invalidate(
      retained.scope,
      [retained.domain],
      undefined,
      "refresh",
    );
    expect(statements.filter((sql) => sql.startsWith("SELECT"))).toEqual([
      "SELECT key, retention, etag FROM cache_entries WHERE scope = ? AND domain = ?",
    ]);
    expect(
      sqlite.prepare("SELECT key, needsRevalidation FROM cache_entries").all(),
    ).toEqual([{ key: "valid", needsRevalidation: 1 }]);
  });

  it("rolls back refresh generations, deletions and markers together when marking fails", async () => {
    const { driver, sqlite } = open();
    const storage = await createSqliteCacheStorage(driver);
    const etag = `"${"a".repeat(64)}"`;
    const retained = entry({
      key: "retained",
      etag,
      retainUntil: 100,
      retention: {
        kind: "revision",
        key: "fixture/chapter",
        revision: "r1",
        etag,
      },
    });
    const temporary = entry({ key: "temporary" });
    await storage.commit(temporary, 0, CLIENT_CACHE_LIMITS, 100);
    await storage.commit(retained, 0, CLIENT_CACHE_LIMITS, 100);
    const before = sqlite
      .prepare("SELECT * FROM cache_entries ORDER BY key")
      .all();
    const scopes = sqlite
      .prepare("SELECT * FROM cache_scopes ORDER BY scope")
      .all();
    sqlite.exec(
      "CREATE TRIGGER interrupt_refresh BEFORE UPDATE OF needsRevalidation ON cache_entries BEGIN SELECT RAISE(ABORT, 'injected failure'); END",
    );
    await expect(
      storage.invalidate(
        retained.scope,
        [retained.domain],
        undefined,
        "refresh",
      ),
    ).rejects.toThrow();
    expect(
      sqlite.prepare("SELECT * FROM cache_entries ORDER BY key").all(),
    ).toEqual(before);
    expect(
      sqlite.prepare("SELECT * FROM cache_scopes ORDER BY scope").all(),
    ).toEqual(scopes);
  });

  it("isolates domains and accounts through the Expo C-string argument boundary", async () => {
    const { driver } = open();
    // Expo's pinned JSI StringFrontendConverter calls NewStringUTF(c_str()).
    // The SQL binding's later explicit length cannot restore a truncated NUL.
    const storage = await createSqliteCacheStorage(
      mapStringBindings(driver, (value) => value.split("\0", 1)[0]),
    );
    const scope = createCacheScope(
      "https://example.test/deploy",
      '学习者😀\0"\\',
    );
    const otherScope = createCacheScope(
      "https://example.test/deploy",
      '学习者😀\0"\\other',
    );
    const key = createCacheKey({
      domain: "navigation",
      id: "directory",
      representation: "directory-v1",
    });
    const row = entry({ scope, key });
    const other = { ...row, scope: otherScope };
    const first = await storage.read(scope, key, 100);
    const another = await storage.read(otherScope, key, 100);
    await storage.invalidate(scope, ["statistics"]);
    expect((await storage.read(scope, key, 100)).generation).toBe(
      first.generation,
    );
    expect(
      await storage.commit(row, first.generation, CLIENT_CACHE_LIMITS, 100),
    ).toMatchObject({ status: "stored" });
    await storage.invalidate(scope, ["navigation"]);
    expect(
      await storage.commit(row, first.generation, CLIENT_CACHE_LIMITS, 100),
    ).toMatchObject({ status: "obsolete" });
    expect((await storage.read(otherScope, key, 100)).generation).toBe(
      another.generation,
    );
    expect(
      await storage.commit(other, another.generation, CLIENT_CACHE_LIMITS, 100),
    ).toMatchObject({ status: "stored" });
    const refreshed = await storage.read(scope, key, 100);
    await storage.invalidate(scope);
    expect(
      await storage.commit(row, refreshed.generation, CLIENT_CACHE_LIMITS, 100),
    ).toMatchObject({ status: "obsolete" });
    expect((await storage.read(otherScope, key, 100)).entry).not.toBeNull();
  });

  it.each(["literal NUL", "native-truncated"])(
    "rebuilds v3 JSON rows while retaining and fencing %s legacy tombstones and writers",
    async (boundary) => {
      const { driver, sqlite } = open();
      const scope = createCacheScope("https://example.test", "alice");
      const key = createCacheKey({
        domain: "navigation",
        id: "directory",
        representation: "directory-v1",
      });
      // Keep this old-owner binding immutable across the upgrade. Merely using
      // the new helper with an old number would not test an actual v3 writer.
      const oldDriver = mapStringBindings(driver, (value) => {
        let legacy = value;
        try {
          const parsed: unknown = JSON.parse(value);
          if (Array.isArray(parsed) && parsed[0] === "client-cache-domain-v2")
            legacy = `\0${JSON.stringify([parsed[1], parsed[2]])}`;
        } catch {
          /* Opaque keys and legacy NUL prefixes are already v3 values. */
        }
        return boundary === "native-truncated"
          ? legacy.split("\0", 1)[0]
          : legacy;
      });
      const oldOwner = await createSqliteCacheStorage(oldDriver);
      const before = await oldOwner.read(scope, key, 100);
      const row = entry({ scope, key });
      expect(
        await oldOwner.commit(row, before.generation, CLIENT_CACHE_LIMITS, 100),
      ).toMatchObject({ status: "stored" });
      sqlite
        .prepare(
          "INSERT INTO cache_scopes (scope, generation, pageRevision) VALUES (?, ?, ?)",
        )
        .run("removed-account", 7, 12);
      sqlite.exec("PRAGMA user_version = 3");
      const upgraded = await createSqliteCacheStorage(driver);
      expect(await upgraded.usage()).toEqual({ entries: 0, bytes: 0 });
      const legacyKey =
        boundary === "native-truncated"
          ? ""
          : `\0${JSON.stringify([scope, "navigation"])}`;
      expect(
        sqlite
          .prepare("SELECT generation FROM cache_scopes WHERE scope = ?")
          .get(legacyKey),
      ).toEqual({ generation: before.generation + 1 });
      expect(
        sqlite
          .prepare(
            "SELECT generation, pageRevision FROM cache_scopes WHERE scope = ?",
          )
          .get("removed-account"),
      ).toEqual({ generation: 8, pageRevision: 12 });
      expect(
        await oldOwner.commit(row, before.generation, CLIENT_CACHE_LIMITS, 100),
      ).toMatchObject({ status: "obsolete" });
      const fresh = await upgraded.read(scope, key, 100);
      expect(
        await upgraded.commit(row, fresh.generation, CLIENT_CACHE_LIMITS, 100),
      ).toMatchObject({ status: "stored" });
      await createSqliteCacheStorage(driver);
      expect((await upgraded.read(scope, key, 100)).entry).not.toBeNull();
      expect(sqlite.prepare("PRAGMA user_version").get()).toEqual({
        user_version: CLIENT_CACHE_STORAGE_VERSION,
      });
      expect(sqlite.prepare("PRAGMA integrity_check").get()).toEqual({
        integrity_check: "ok",
      });
    },
  );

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
    const directory = mkdtempSync(
      join(tmpdir(), "noquitlingo-client-cache-test-"),
    );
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

  it("evicts exact scope/key pairs without deleting their cross-account counterparts", async () => {
    const { driver, sqlite } = open();
    const storage = await createSqliteCacheStorage(driver);
    for (const scope of ["account-a", "account-b"]) {
      for (const key of ["left", "right"]) {
        const expired = (scope === "account-a") === (key === "left");
        await storage.commit(
          entry({ scope, key, retainUntil: expired ? 10_000 : 30_000 }),
          0,
          CLIENT_CACHE_LIMITS,
          100,
        );
      }
    }
    expect(
      await storage.commit(
        entry({ key: "fresh", retainUntil: 30_000 }),
        0,
        CLIENT_CACHE_LIMITS,
        15_000,
      ),
    ).toEqual({ status: "stored", evicted: 2 });
    expect(
      sqlite
        .prepare("SELECT scope, key FROM cache_entries ORDER BY scope, key")
        .all(),
    ).toEqual([
      { scope: "account-a", key: "fresh" },
      { scope: "account-a", key: "right" },
      { scope: "account-b", key: "left" },
    ]);
  });

  it("rolls back earlier eviction batches and the new response if a later batch fails", async () => {
    const { driver, sqlite } = open();
    const storage = await createSqliteCacheStorage(driver);
    const insert = sqlite.prepare(
      "INSERT INTO cache_entries(scope,key,domain,representation,schema,payload,bytes,validatedAt,accessedAt,retainUntil) VALUES ('account-a',?,'navigation','summary-v1',1,'{}',2,100,100,1000)",
    );
    for (let i = 0; i < 600; i++)
      insert.run(`old-${String(i).padStart(3, "0")}`);
    sqlite.exec(
      "CREATE TRIGGER interrupt_eviction BEFORE DELETE ON cache_entries WHEN OLD.key = 'old-599' BEGIN SELECT RAISE(ABORT, 'eviction interrupted'); END",
    );
    await expect(
      storage.commit(entry(), 0, CLIENT_CACHE_LIMITS, 2000),
    ).rejects.toThrow("eviction interrupted");
    expect(
      sqlite.prepare("SELECT COUNT(*) AS count FROM cache_entries").get(),
    ).toEqual({ count: 600 });
    expect(
      sqlite
        .prepare("SELECT key FROM cache_entries WHERE key = 'resource'")
        .all(),
    ).toEqual([]);
    expect(sqlite.prepare("SELECT * FROM cache_scopes").all()).toEqual([]);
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

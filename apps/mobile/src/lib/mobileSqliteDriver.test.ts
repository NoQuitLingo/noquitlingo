import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLIENT_CACHE_LIMITS,
  createCacheKey,
  createCacheScope,
  createSqliteCacheStorage,
  createSqliteMediaIndex,
  type CacheDomain,
} from "@lumoralingo/shared/client-cache";
import { openMobileSqlite } from "./mobileSqliteDriver";
import type { MobileSqliteObservation } from "./mobileSqliteProfile";
import {
  createSqliteLocalDataStorage,
  type LocalRecord,
} from "@lumoralingo/shared/local-data";

const fixture = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@op-engineering/op-sqlite", () => ({ open: fixture.open }));
const nativeDatabases: ReturnType<typeof nativeDatabase>[] = [];
function nativeDatabase() {
  const raw = new DatabaseSync(":memory:");
  const native = {
    raw,
    execute: vi.fn(
      async (sql: string, values: Array<string | number | null> = []) => {
        const statement = raw.prepare(sql);
        if (statement.columns().length)
          return { rows: statement.all(...values).map((row) => ({ ...row })) };
        statement.run(...values);
        return { rows: [] };
      },
    ),
    close: vi.fn(() => raw.close()),
  };
  return native;
}
const location = {
  name: "client-read.sqlite",
  directory: "/owned/client-read",
} as const;
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
beforeEach(() => {
  vi.stubGlobal("__lumoraMobileSqliteOwnersV1", new Map());
  fixture.open.mockReset().mockImplementation(() => {
    const native = nativeDatabase();
    nativeDatabases.push(native);
    return native;
  });
});
afterEach(() => {
  for (const native of nativeDatabases.splice(0))
    if (native.raw.isOpen) native.raw.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("OP SQLite native driver", () => {
  it("binds values and returns ordinary typed rows without changing text, numbers or null", async () => {
    const lease = await openMobileSqlite(location);
    const values = ["学习🙂 العربية'; SELECT ?", 1780000000123, null] as const;
    const rows = await lease.database.all<{
      text: string;
      count: number;
      missing: null;
    }>("SELECT ? AS text, ? AS count, ? AS missing", values);
    expect(rows).toEqual([
      { text: values[0], count: values[1], missing: null },
    ]);
    expect(Object.getPrototypeOf(rows[0])).toBe(Object.prototype);
    expect(nativeDatabases[0].execute).toHaveBeenCalledWith(
      "SELECT ? AS text, ? AS count, ? AS missing",
      [...values],
    );
    await lease.close();
  });

  it("supports shared JSON and media schemas, generation fences and real rollback", async () => {
    const json = await openMobileSqlite(location);
    const media = await openMobileSqlite({
      directory: "/owned/client-media",
      name: "media-index.sqlite",
    });
    const storage = await createSqliteCacheStorage(json.database);
    const index = await createSqliteMediaIndex(media.database);
    const key = createCacheKey({
      domain: "navigation",
      representation: "test-v1",
      id: "home",
    });
    const first = await storage.read("a", key, 1);
    const entry = {
      scope: "a",
      key,
      domain: "navigation" as const,
      representation: "test-v1",
      schema: 1 as const,
      payload: '{"text":"hello"}',
      bytes: 16,
      validatedAt: 1,
      accessedAt: 1,
      retainUntil: 1000,
    };
    expect(
      (await storage.commit(entry, first.generation, CLIENT_CACHE_LIMITS, 1))
        .status,
    ).toBe("stored");
    await storage.invalidate("a", ["statistics"]);
    expect((await storage.read("a", key, 1)).entry?.payload).toBe(
      entry.payload,
    );
    await storage.invalidate("a", ["navigation"]);
    expect(
      (await storage.commit(entry, first.generation, CLIENT_CACHE_LIMITS, 1))
        .status,
    ).toBe("obsolete");
    const m = {
      scope: "a",
      key: "a".repeat(64),
      fileId: `${"b".repeat(32)}.image`,
      mime: "image/png" as const,
      bytes: 123,
      validatedAt: 1,
      accessedAt: 1,
      retainUntil: 1000,
    };
    const mediaGeneration = (await index.read("a", m.key, 1)).generation;
    expect(await index.commit(m, mediaGeneration, 1)).toBe("stored");
    expect((await index.read("a", m.key, 1)).entry).toEqual({
      ...m,
      etag: null,
      lastModified: null,
    });
    const sibling = {
      ...m,
      key: "c".repeat(64),
      fileId: `${"d".repeat(32)}.image`,
    };
    const siblingGeneration = (await index.read("a", sibling.key, 1))
      .generation;
    await index.invalidate("a", m.key);
    expect(await index.commit(m, mediaGeneration, 1)).toBe("obsolete");
    expect(await index.commit(sibling, siblingGeneration, 1)).toBe("stored");
    const refreshedGeneration = (await index.read("a", m.key, 1)).generation;
    expect(await index.commit(m, refreshedGeneration, 1)).toBe("stored");
    await index.invalidate("a");
    expect(await index.commit(m, refreshedGeneration, 1)).toBe("obsolete");
    expect(await index.commit(sibling, siblingGeneration, 1)).toBe("obsolete");
    await expect(
      json.database.transaction(async (tx) => {
        await tx.run(
          "INSERT INTO cache_scopes(scope,generation) VALUES (?,?)",
          ["rollback", 7],
        );
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    expect(
      await json.database.all(
        "SELECT scope FROM cache_scopes WHERE scope = ?",
        ["rollback"],
      ),
    ).toEqual([]);
    expect(await json.database.all("PRAGMA integrity_check")).toEqual([
      { integrity_check: "ok" },
    ]);
    expect(await media.database.all("PRAGMA integrity_check")).toEqual([
      { integrity_check: "ok" },
    ]);
    await json.close();
    await media.close();
  });

  it("reuses the connection/executor across module reloads and closes only the last lease", async () => {
    const first = await openMobileSqlite(location);
    vi.resetModules();
    const { openMobileSqlite: reloaded } = await import("./mobileSqliteDriver");
    const second = await reloaded(location);
    expect(fixture.open).toHaveBeenCalledExactlyOnceWith({
      name: "client-read.sqlite",
      location: "/owned/client-read",
    });
    const native = nativeDatabases[0];
    await first.database.run("CREATE TABLE retained(value TEXT)");
    await first.close();
    expect(native.close).not.toHaveBeenCalled();
    await second.database.run("INSERT INTO retained VALUES (?)", [
      "same connection",
    ]);
    expect(await second.database.all("SELECT * FROM retained")).toEqual([
      { value: "same connection" },
    ]);
    await expect(first.database.run("DELETE FROM retained")).rejects.toThrow(
      "Client cache unavailable",
    );
    await second.close();
    await second.close();
    expect(native.close).toHaveBeenCalledOnce();
    const reopened = await reloaded(location);
    expect(fixture.open).toHaveBeenCalledTimes(2);
    await reopened.close();
  });

  it("lets a saved-data read reach SQLite before its queue deadline during bulk ingestion", async () => {
    const lease = await openMobileSqlite({ memory: true });
    const storage = await createSqliteLocalDataStorage(lease.database);
    const scope = createCacheScope("https://fixture.test", "saved-account");
    const generation = await storage.admit(scope);
    const records = (prefix: string): LocalRecord[] =>
      Array.from({ length: 200 }, (_, index) => ({
        collection: "library-items",
        id: `${prefix}-${index}`,
        parent: "books",
        order: String(index).padStart(3, "0"),
        search: "",
        revision: "1",
        value: { index },
      }));
    const old = records("old");
    await storage.apply(scope, generation, { origin: "remote", upserts: old });
    const native = nativeDatabases[0];
    const execute = native.execute.getMockImplementation()!;
    vi.useFakeTimers();
    // Model native round-trip latency, not a slow SQL query or a longer test
    // timeout. The real executor retains its unchanged two-second admission cap.
    native.execute.mockImplementation(async (sql, values = []) => {
      if (values.length > 999) throw new Error("too many SQL variables");
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
      return execute(sql, values);
    });
    const write = storage.apply(scope, generation, {
      origin: "remote",
      upserts: records("new"),
      removals: old.map(({ collection, id }) => ({ collection, id })),
    });
    const read = storage.query(scope, {
      collection: "library-items",
      limit: 200,
    });
    const ready = vi.fn(),
      failed = vi.fn();
    void read.then(ready, failed);
    try {
      await vi.advanceTimersByTimeAsync(1900);
      expect(failed).not.toHaveBeenCalled();
      expect(ready).toHaveBeenCalledOnce();
      expect((await read).records.map((row) => row.id)).toEqual(
        Array.from({ length: 200 }, (_, index) => `new-${index}`),
      );
      expect((await write).status).toBe("committed");
    } finally {
      await vi.runAllTimersAsync();
      await Promise.allSettled([write, read]);
      await lease.close();
    }
  });

  it.each(["eviction", "refresh"] as const)(
    "lets a saved response read start before its deadline during bulk %s",
    async (mode) => {
      const lease = await openMobileSqlite({ memory: true });
      const storage = await createSqliteCacheStorage(lease.database);
      const native = nativeDatabases[0];
      const scope = createCacheScope(
        "https://fixture.test",
        "response-account",
      );
      const domains: CacheDomain[] =
        mode === "refresh"
          ? [
              "navigation",
              "reading-core",
              "player-core",
              "visual-content",
              "ocr-result",
              "user-state-preview",
            ]
          : (Object.keys(CLIENT_CACHE_LIMITS.domains) as CacheDomain[]);
      const keyFor = (domain: CacheDomain, id: string) =>
        createCacheKey({ domain, representation: "test-v1", id });
      const etag = `"${"a".repeat(64)}"`;
      const retention = JSON.stringify({
        kind: "revision",
        key: "fixture/chapter",
        revision: "r1",
        etag,
      });
      // Refresh retains each domain's even-indexed rows; quotas may vary.
      const retainedEntries = domains.reduce(
        (total, domain) =>
          total + Math.ceil(CLIENT_CACHE_LIMITS.domains[domain].maxEntries / 2),
        0,
      );
      // Populate a bounded fixture directly; measure maintenance, not seeding.
      const insert = native.raw.prepare(
        "INSERT INTO cache_entries(scope,key,domain,representation,schema,payload,bytes,validatedAt,accessedAt,retainUntil,etag,retention) VALUES (?,?,?,'test-v1',1,'{}',2,100,100,1000,?,?)",
      );
      for (const domain of domains) {
        for (let i = 0; i < CLIENT_CACHE_LIMITS.domains[domain].maxEntries; i++)
          insert.run(
            scope,
            keyFor(domain, `row-${i}`),
            domain,
            etag,
            mode === "refresh" && i % 2 === 0 ? retention : null,
          );
      }
      const execute = native.execute.getMockImplementation()!;
      vi.useFakeTimers();
      // Explicitly modeled native latency, with the real admission deadline.
      native.execute.mockImplementation(async (sql, values = []) => {
        if (values.length > 999) throw new Error("too many SQL variables");
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
        return execute(sql, values);
      });
      const freshKey = keyFor("dictionary", "fresh");
      const maintenance =
        mode === "refresh"
          ? storage.invalidate(scope, domains, undefined, "refresh")
          : storage.commit(
              {
                schema: 1,
                scope,
                key: freshKey,
                domain: "dictionary",
                representation: "test-v1",
                payload: "{}",
                bytes: 2,
                validatedAt: 2000,
                accessedAt: 2000,
                retainUntil: 10_000,
              },
              0,
              CLIENT_CACHE_LIMITS,
              2000,
            );
      const read = storage.read(
        scope,
        mode === "refresh" ? keyFor("reading-core", "row-0") : freshKey,
        2000,
      );
      const settled = Promise.allSettled([maintenance, read]);
      const ready = vi.fn(),
        failed = vi.fn();
      void read.then(ready, failed);
      try {
        await vi.advanceTimersByTimeAsync(2100);
        expect(failed).not.toHaveBeenCalled();
        expect(ready).toHaveBeenCalledOnce();
        expect((await read).entry?.payload).toBe("{}");
        expect((await read).entry?.needsRevalidation).toBe(
          mode === "refresh" ? true : undefined,
        );
        expect(
          (await settled).every((result) => result.status === "fulfilled"),
        ).toBe(true);
        expect(
          native.raw
            .prepare(
              "SELECT COUNT(*) AS entries, SUM(needsRevalidation) AS marked FROM cache_entries",
            )
            .get(),
        ).toEqual(
          mode === "refresh"
            ? { entries: retainedEntries, marked: retainedEntries }
            : { entries: 1, marked: 0 },
        );
      } finally {
        await vi.runAllTimersAsync();
        await settled;
        await lease.close();
      }
    },
  );

  it("opens independent memory probes instead of files or pooled connections", async () => {
    const first = await openMobileSqlite({ memory: true }),
      second = await openMobileSqlite({ memory: true });
    expect(fixture.open.mock.calls).toEqual([
      [{ name: "client-cache-probe", location: ":memory:" }],
      [{ name: "client-cache-probe", location: ":memory:" }],
    ]);
    await first.database.run("CREATE TABLE private_probe(value INTEGER)");
    expect(
      await second.database.all(
        "SELECT name FROM sqlite_master WHERE name = 'private_probe'",
      ),
    ).toEqual([]);
    await first.close();
    expect(nativeDatabases[1].close).not.toHaveBeenCalled();
    await second.close();
  });

  it.each(["cancel", "expire"])(
    "rejects %s queued work without running it after a long transaction",
    async (outcome) => {
      const lease = await openMobileSqlite(location),
        entered = deferred(),
        held = deferred();
      vi.useFakeTimers();
      const finished = vi.fn();
      const running = lease.database
        .transaction(async () => {
          entered.resolve();
          await held.promise;
        })
        .then(finished);
      await entered.promise;
      const controller = new AbortController(),
        work = vi.fn(async () => undefined);
      const queued = lease.database.transaction(work, controller.signal);
      const rejected = expect(queued).rejects.toMatchObject({
        name: "CacheStorageNotStartedError",
      });
      if (outcome === "cancel") controller.abort();
      await vi.advanceTimersByTimeAsync(3000);
      await rejected;
      expect(finished).not.toHaveBeenCalled();
      expect(work).not.toHaveBeenCalled();
      expect(
        nativeDatabases[0].execute.mock.calls.filter(
          ([sql]) => sql === "BEGIN IMMEDIATE",
        ),
      ).toHaveLength(1);
      held.resolve();
      await running;
      expect(work).not.toHaveBeenCalled();
      await lease.close();
    },
  );

  it("keeps running transactions alive past UI deadlines and waits for completion before close", async () => {
    const lease = await openMobileSqlite(location),
      held = deferred(),
      entered = deferred();
    const native = nativeDatabases[0];
    await lease.database.run("CREATE TABLE retained(value INTEGER)");
    vi.useFakeTimers();
    const running = lease.database.transaction(async (tx) => {
      entered.resolve();
      await held.promise;
      await tx.run("INSERT INTO retained VALUES (1)");
      return 7;
    });
    await entered.promise;
    const closed = vi.fn();
    const closing = lease.close().then(closed);
    await vi.advanceTimersByTimeAsync(5000);
    expect(native.close).not.toHaveBeenCalled();
    expect(closed).not.toHaveBeenCalled();
    held.resolve();
    expect(await running).toBe(7);
    await closing;
    expect(native.execute.mock.calls.map(([sql]) => sql).slice(-2)).toEqual([
      "INSERT INTO retained VALUES (1)",
      "COMMIT",
    ]);
    expect(native.close).toHaveBeenCalledOnce();
  });

  it("does not overlap another owner's work with pending ROLLBACK", async () => {
    const first = await openMobileSqlite(location),
      second = await openMobileSqlite(location),
      rollback = deferred(),
      entered = deferred();
    const native = nativeDatabases[0],
      execute = native.execute.getMockImplementation()!;
    native.execute.mockImplementation(async (sql, values) => {
      if (sql === "ROLLBACK") {
        entered.resolve();
        await rollback.promise;
      }
      return execute(sql, values);
    });
    const running = first.database.transaction(async () => {
      throw new Error("transaction failed");
    });
    const failed = expect(running).rejects.toThrow("transaction failed");
    await entered.promise;
    const queued = second.database.all("SELECT 42 AS answer");
    await Promise.resolve();
    expect(native.execute).not.toHaveBeenCalledWith("SELECT 42 AS answer", []);
    rollback.resolve();
    await failed;
    expect(await queued).toEqual([{ answer: 42 }]);
    await first.close();
    await second.close();
  });

  it("allows another database path to run independently of a blocked transaction", async () => {
    const first = await openMobileSqlite(location),
      second = await openMobileSqlite({
        directory: "/owned/client-page-images",
        name: "media-index.sqlite",
      }),
      held = deferred(),
      entered = deferred();
    const running = first.database.transaction(async () => {
      entered.resolve();
      await held.promise;
    });
    await entered.promise;
    expect(await second.database.all("SELECT 1 AS ready")).toEqual([
      { ready: 1 },
    ]);
    held.resolve();
    await running;
    await first.close();
    await second.close();
  });

  it("balances a failed native open so a later attempt can recover", async () => {
    fixture.open.mockImplementationOnce(() => {
      throw new Error("native unavailable");
    });
    await expect(openMobileSqlite(location)).rejects.toThrow(
      "native unavailable",
    );
    const lease = await openMobileSqlite(location);
    expect(fixture.open).toHaveBeenCalledTimes(2);
    await lease.close();
    expect(nativeDatabases[0].close).toHaveBeenCalledOnce();
  });

  it("does not reuse or replace a connection whose native close outcome is uncertain", async () => {
    const lease = await openMobileSqlite(location),
      native = nativeDatabases[0];
    native.close.mockImplementation(() => {
      throw new Error("close failed");
    });
    await expect(lease.close()).rejects.toThrow("close failed");
    await expect(openMobileSqlite(location)).rejects.toThrow(
      "Client cache unavailable",
    );
    expect(fixture.open).toHaveBeenCalledOnce();
  });

  it("attributes a queued timeout to its running statement and separates queue time from execution", async () => {
    const events: MobileSqliteObservation[] = [];
    const lease = await openMobileSqlite(
      { memory: true },
      (event) => events.push(event),
      true,
    );
    const native = nativeDatabases[0];
    native.raw.exec(
      "CREATE TABLE local_records(scope TEXT, collection TEXT, payload TEXT)",
    );
    const insert = native.raw.prepare(
      "INSERT INTO local_records VALUES (?,?,?)",
    );
    insert.run("private-scope", "library-items", "secret-one");
    insert.run("private-scope", "library-items", "secret-two");
    const entered = deferred(),
      held = deferred();
    const execute = native.execute.getMockImplementation()!;
    native.execute.mockImplementation(async (sql, values) => {
      if (sql.startsWith("SELECT payload FROM local_records")) {
        entered.resolve();
        await held.promise;
      }
      return execute(sql, values);
    });
    vi.useFakeTimers();
    const running = lease.database.transaction((tx) =>
      tx.all(
        "SELECT payload FROM local_records WHERE scope = ? AND collection = ?",
        ["private-scope", "library-items"],
      ),
    );
    await entered.promise;
    const queued = lease.database.all("SELECT 1 AS timed_out");
    const rejected = expect(queued).rejects.toMatchObject({
      name: "CacheStorageNotStartedError",
    });
    let following: Promise<unknown> | undefined;
    try {
      await vi.advanceTimersByTimeAsync(2000);
      await rejected;
      const timeout = events.find(
        (event) => event.phase === "native-not-started",
      )!;
      expect(timeout.profile).toMatchObject({
        work: "all",
        queueMs: 2000,
        executionMs: 0,
        statements: 0,
      });
      expect(timeout.blocker?.profile).toMatchObject({
        work: "transaction",
        queueMs: 0,
        executionMs: 2000,
        statements: 2,
        statementAwaitMs: 2000,
        activeStatement: "records-read.library",
        activeStatementMs: 2000,
      });
      following = lease.database.all("SELECT 7 AS answer");
      await vi.advanceTimersByTimeAsync(500);
      held.resolve();
      expect(await running).toEqual([
        { payload: "secret-one" },
        { payload: "secret-two" },
      ]);
      expect(await following).toEqual([{ answer: 7 }]);
      const completed = events.find(
        (event) =>
          event.phase === "native-completed" &&
          event.operation === timeout.blocker?.operation,
      )!;
      expect(completed.profile).toMatchObject({
        work: "transaction",
        queueMs: 0,
        executionMs: 2500,
        statements: 3,
        statementAwaitMs: 2500,
        slowestStatement: "records-read.library",
        slowestStatementMs: 2500,
        maxBindings: 2,
        maxResultRows: 2,
        resultChars: 20,
      });
      expect(events.at(-1)?.profile).toMatchObject({
        work: "all",
        queueMs: 500,
        executionMs: 0,
        statements: 1,
      });
      const encoded = JSON.stringify(events);
      for (const secret of [
        "private-scope",
        "secret-one",
        "secret-two",
        "SELECT",
        "local_records",
        "library-items",
      ])
        expect(encoded).not.toContain(secret);
    } finally {
      held.resolve();
      await vi.runAllTimersAsync();
      await Promise.allSettled([running, queued, following]);
      await lease.close();
    }
  });

  it("contains observer failures and emits only fixed numeric/state observations", async () => {
    const observations: unknown[] = [];
    const lease = await openMobileSqlite(
      location,
      (event) => {
        observations.push(event);
        throw new Error("observer");
      },
      true,
    );
    expect(
      await lease.database.all("SELECT ? AS value", ["private-content"]),
    ).toEqual([{ value: "private-content" }]);
    await lease.close();
    const encoded = JSON.stringify(observations);
    expect(encoded).toContain("native-completed");
    for (const secret of ["private-content", "SELECT", "/owned/", "sqlite"])
      expect(encoded).not.toContain(secret);
  });
});

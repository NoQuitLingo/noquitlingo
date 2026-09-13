import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMobileCacheDatabase } from "./mobileCacheDatabase";

const mocks = vi.hoisted(() => {
  const state = {
    version: "3.50.3" as unknown,
    journal: "wal",
    permitChange: true,
    events: [] as string[],
  };
  const database = {
    runAsync: vi.fn(),
    getAllAsync: vi.fn(async () => []),
    getFirstAsync: vi.fn(async (sql: string) => {
      state.events.push(sql);
      return sql.includes("sqlite_version()")
        ? { version: state.version }
        : { journal_mode: state.journal };
    }),
    execAsync: vi.fn(async (sql: string) => {
      state.events.push(sql);
      if (state.permitChange && sql.includes("PRAGMA journal_mode =")) {
        state.journal = sql.includes("= WAL") ? "wal" : "delete";
      }
    }),
    closeAsync: vi.fn(async () => {}),
  };
  return { state, database, open: vi.fn(async () => database), mkdir: vi.fn() };
});

vi.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///owned-app-cache/",
  makeDirectoryAsync: mocks.mkdir,
}));
vi.mock("expo-sqlite", () => ({ openDatabaseAsync: mocks.open }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.state.version = "3.50.3";
  mocks.state.journal = "wal";
  mocks.state.permitChange = true;
  mocks.state.events = [];
});

afterEach(() => {
  vi.useRealTimers();
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("native cache execution lifetime", () => {
  it("serializes opening, initialization and pragmas across owners of Expo's reused connection", async () => {
    const entered = deferred();
    const release = deferred();
    const first = createMobileCacheDatabase(
      "client-read",
      "client-read.sqlite",
      async (driver) => {
        await driver.transaction(async () => {
          entered.resolve();
          await release.promise;
        });
        return driver;
      },
    );
    await entered.promise;
    const initialize = vi.fn(async () => ({}));
    const second = createMobileCacheDatabase(
      "client-read",
      "client-read.sqlite",
      initialize,
    );
    try {
      await vi.waitFor(() => expect(mocks.mkdir).toHaveBeenCalledTimes(2));
      expect(mocks.open).toHaveBeenCalledOnce();
      expect(initialize).not.toHaveBeenCalled();
      expect(
        mocks.state.events.filter((sql) =>
          sql.startsWith("PRAGMA busy_timeout"),
        ),
      ).toHaveLength(1);
      expect(mocks.database.closeAsync).not.toHaveBeenCalled();
    } finally {
      release.resolve();
      await Promise.all([first, second]);
    }
    expect(mocks.open).toHaveBeenCalledTimes(2);
    expect(initialize).toHaveBeenCalledOnce();
    const commit = mocks.state.events.indexOf("COMMIT");
    const secondPragma = mocks.state.events.findIndex(
      (sql, i) => i > 0 && sql.startsWith("PRAGMA busy_timeout"),
    );
    expect(commit).toBeLessThan(secondPragma);
  });

  it.each(["cancel", "expire"])(
    "does not start %s queued work or settle running native work at a UI deadline",
    async (outcome) => {
      const driver = await createMobileCacheDatabase(
        "client-read",
        "client-read.sqlite",
        async (driver) => driver,
      );
      vi.useFakeTimers();
      const entered = deferred();
      const release = deferred();
      const finished = vi.fn();
      const running = driver
        .transaction(async () => {
          entered.resolve();
          await release.promise;
        })
        .then(finished);
      await entered.promise;
      const controller = new AbortController();
      const work = vi.fn(async () => undefined);
      const queued = driver.transaction(work, controller.signal);
      const rejected = expect(queued).rejects.toMatchObject({
        name: "CacheStorageNotStartedError",
      });
      try {
        if (outcome === "cancel") controller.abort();
        await vi.advanceTimersByTimeAsync(3_000);
        await rejected;
        expect(finished).not.toHaveBeenCalled();
        expect(work).not.toHaveBeenCalled();
        expect(
          mocks.state.events.filter((sql) => sql === "BEGIN IMMEDIATE"),
        ).toHaveLength(1);
        expect(mocks.database.closeAsync).not.toHaveBeenCalled();
      } finally {
        release.resolve();
        await running;
      }
      expect(finished).toHaveBeenCalledOnce();
      expect(work).not.toHaveBeenCalled();
    },
  );
});

describe("native disposable cache journal policy", () => {
  it.each([
    ["3.50.3", "DELETE"],
    ["3.50.6", "DELETE"],
    ["3.51.2", "DELETE"],
    ["3.44.5", "DELETE"],
    ["3.49.9", "DELETE"],
    ["3.44.6", "WAL"],
    ["3.50.7", "WAL"],
    ["3.50.8", "WAL"],
    ["3.51.3", "WAL"],
    ["3.53.4", "WAL"],
    ["4.0.0", "WAL"],
    ["unknown", "DELETE"],
    ["3.50.3-custom", "DELETE"],
    [null, "DELETE"],
  ])("selects %s's safe journal as %s", async (version, journal) => {
    mocks.state.version = version;
    const storage = { retained: "existing scoped data" };
    const result = await createMobileCacheDatabase(
      "client-read",
      "client-read.sqlite",
      async () => {
        mocks.state.events.push("owner-verified");
        return storage;
      },
    );
    expect(result).toBe(storage);
    const pragma = `PRAGMA journal_mode = ${journal}; PRAGMA synchronous = ${journal === "WAL" ? "NORMAL" : "FULL"}`;
    expect(mocks.database.execAsync).toHaveBeenCalledWith(pragma);
    expect(mocks.state.events.indexOf("owner-verified")).toBeLessThan(
      mocks.state.events.indexOf(pragma),
    );
    expect(mocks.database.getFirstAsync).toHaveBeenCalledWith(
      "PRAGMA journal_mode",
    );
    expect(mocks.database.closeAsync).not.toHaveBeenCalled();
  });

  it.each(["client-media", "client-page-images"] as const)(
    "also protects the %s index without changing its private path",
    async (directory) => {
      await createMobileCacheDatabase(
        directory,
        "media-index.sqlite",
        async () => ({}),
      );
      expect(mocks.open).toHaveBeenCalledWith(
        "media-index.sqlite",
        {},
        `file:///owned-app-cache/${directory}/`,
      );
      expect(mocks.state.journal).toBe("delete");
    },
  );

  it("does not change foreign database journal state before owner validation", async () => {
    await expect(
      createMobileCacheDatabase(
        "client-read",
        "client-read.sqlite",
        async () => {
          throw new Error("foreign database");
        },
      ),
    ).rejects.toThrow("foreign database");
    expect(mocks.state.journal).toBe("wal");
    expect(mocks.database.getFirstAsync).not.toHaveBeenCalled();
    expect(mocks.database.closeAsync).toHaveBeenCalledOnce();
  });

  it("closes a connection that cannot leave unsafe WAL instead of admitting it", async () => {
    mocks.state.permitChange = false;
    await expect(
      createMobileCacheDatabase(
        "client-read",
        "client-read.sqlite",
        async () => ({}),
      ),
    ).rejects.toThrow("Client cache journal unavailable");
    expect(mocks.database.closeAsync).toHaveBeenCalledOnce();
  });
});

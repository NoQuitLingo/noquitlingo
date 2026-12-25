import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMobileCacheDatabase } from "./mobileCacheDatabase";

const mocks = vi.hoisted(() => ({
  state: {
    version: "3.53.4" as unknown,
    journal: "delete",
    synchronous: 2,
    permitJournal: true,
    permitSync: true,
    directory: "file:///owned-app-cache/" as string | null,
    events: [] as string[],
  },
  native: { execute: vi.fn(), close: vi.fn() },
  open: vi.fn(),
  mkdir: vi.fn(),
}));
vi.mock("expo-file-system/legacy", () => ({
  get documentDirectory() {
    return mocks.state.directory;
  },
  makeDirectoryAsync: mocks.mkdir,
}));
vi.mock("@op-engineering/op-sqlite", () => ({ open: mocks.open }));

beforeEach(() => {
  vi.stubGlobal("__noQuitLingoMobileSqliteOwnersV1", new Map());
  vi.clearAllMocks();
  Object.assign(mocks.state, {
    version: "3.53.4",
    journal: "delete",
    synchronous: 2,
    permitJournal: true,
    permitSync: true,
    directory: "file:///owned-app-cache/",
    events: [],
  });
  mocks.open.mockReset().mockReturnValue(mocks.native);
  mocks.native.close.mockReset();
  mocks.native.execute.mockReset().mockImplementation(async (sql: string) => {
    mocks.state.events.push(sql);
    if (sql === "SELECT sqlite_version() AS version")
      return { rows: [{ version: mocks.state.version }] };
    if (sql === "PRAGMA journal_mode")
      return { rows: [{ journal_mode: mocks.state.journal }] };
    if (sql === "PRAGMA synchronous")
      return { rows: [{ synchronous: mocks.state.synchronous }] };
    if (sql.startsWith("PRAGMA journal_mode =") && mocks.state.permitJournal)
      mocks.state.journal = sql.endsWith("WAL") ? "wal" : "delete";
    if (sql.startsWith("PRAGMA synchronous =") && mocks.state.permitSync)
      mocks.state.synchronous = sql.endsWith("NORMAL") ? 1 : 2;
    return { rows: [] };
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("native cache initialization ownership", () => {
  it("shares one connection and serializes setup behind another owner's transaction", async () => {
    const entered = deferred(),
      release = deferred();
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
        mocks.state.events.filter((x) => x === "PRAGMA busy_timeout = 5000"),
      ).toHaveLength(1);
      expect(mocks.native.close).not.toHaveBeenCalled();
    } finally {
      release.resolve();
      await Promise.all([first, second]);
    }
    expect(mocks.open).toHaveBeenCalledOnce();
    expect(initialize).toHaveBeenCalledOnce();
    expect(mocks.state.events.indexOf("COMMIT")).toBeLessThan(
      mocks.state.events.lastIndexOf("PRAGMA busy_timeout = 5000"),
    );
  });

  it("retains a healthy owner when another initializer fails", async () => {
    const driver = await createMobileCacheDatabase(
      "client-read",
      "client-read.sqlite",
      async (d) => d,
    );
    await expect(
      createMobileCacheDatabase(
        "client-read",
        "client-read.sqlite",
        async () => {
          throw new Error("initializer");
        },
      ),
    ).rejects.toThrow("initializer");
    expect(mocks.open).toHaveBeenCalledOnce();
    expect(mocks.native.close).not.toHaveBeenCalled();
    await driver.run("SELECT 1");
    expect(mocks.native.execute).toHaveBeenLastCalledWith("SELECT 1", []);
  });

  it("retires a failed initializer's escaped driver and closes after its pending native work", async () => {
    const held = deferred(),
      entered = deferred();
    const execute = mocks.native.execute.getMockImplementation()!;
    mocks.native.execute.mockImplementation(
      async (sql: string, values: unknown[]) => {
        if (sql === "SELECT held") {
          entered.resolve();
          await held.promise;
        }
        return execute(sql, values);
      },
    );
    let leaked!: Parameters<Parameters<typeof createMobileCacheDatabase>[2]>[0];
    let pending!: Promise<void>;
    const opening = createMobileCacheDatabase(
      "client-read",
      "client-read.sqlite",
      async (driver) => {
        leaked = driver;
        pending = driver.run("SELECT held");
        await entered.promise;
        throw new Error("initializer");
      },
    );
    const failure = expect(opening).rejects.toThrow("initializer");
    await entered.promise;
    expect(mocks.native.close).not.toHaveBeenCalled();
    held.resolve();
    await pending;
    await failure;
    expect(mocks.native.close).toHaveBeenCalledOnce();
    await expect(leaked.run("SELECT retired")).rejects.toThrow(
      "Client cache unavailable",
    );
    expect(mocks.native.execute).not.toHaveBeenCalledWith("SELECT retired", []);
  });
});

describe("native retained content journal policy", () => {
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
    expect(
      await createMobileCacheDatabase(
        "client-read",
        "client-read.sqlite",
        async () => {
          mocks.state.events.push("owner-verified");
          return storage;
        },
      ),
    ).toBe(storage);
    const pragma = `PRAGMA journal_mode = ${journal}`;
    expect(mocks.native.execute).toHaveBeenCalledWith(pragma, []);
    expect(mocks.native.execute).toHaveBeenCalledWith(
      "PRAGMA synchronous = FULL",
      [],
    );
    expect(mocks.state.events.indexOf("owner-verified")).toBeLessThan(
      mocks.state.events.indexOf(pragma),
    );
    expect(mocks.native.execute).toHaveBeenCalledWith(
      "PRAGMA journal_mode",
      [],
    );
    expect(mocks.native.execute).toHaveBeenCalledWith("PRAGMA synchronous", []);
    expect(mocks.native.close).not.toHaveBeenCalled();
    expect(mocks.state.events.every((sql) => !sql.includes(";"))).toBe(true);
  });

  it.each(["client-media", "client-page-images"] as const)(
    "preserves the %s private index path",
    async (directory) => {
      await createMobileCacheDatabase(
        directory,
        "media-index.sqlite",
        async () => ({}),
      );
      expect(mocks.open).toHaveBeenCalledWith({
        name: "media-index.sqlite",
        location: `/owned-app-cache/client-content/${directory}`,
      });
      expect(mocks.mkdir).toHaveBeenCalledWith(
        `file:///owned-app-cache/client-content/${directory}/`,
        { intermediates: true },
      );
    },
  );

  it("decodes the trusted native directory without moving the existing database", async () => {
    mocks.state.directory = "file:///owned%20cache/%E5%AD%A6%E4%B9%A0/";
    await createMobileCacheDatabase(
      "client-read",
      "client-read.sqlite",
      async () => ({}),
    );
    expect(mocks.open).toHaveBeenCalledWith({
      name: "client-read.sqlite",
      location: "/owned cache/学习/client-content/client-read",
    });
  });

  it.each([
    null,
    "content://cache/",
    "file://foreign/cache/",
    "file:///cache/?token=secret",
    "file:///cache/%00/",
  ])(
    "rejects an unavailable/non-local root before native open (%s)",
    async (directory) => {
      mocks.state.directory = directory;
      await expect(
        createMobileCacheDatabase(
          "client-read",
          "client-read.sqlite",
          async () => ({}),
        ),
      ).rejects.toThrow();
      expect(mocks.open).not.toHaveBeenCalled();
    },
  );

  it("does not change a foreign database journal before owner validation", async () => {
    await expect(
      createMobileCacheDatabase(
        "client-read",
        "client-read.sqlite",
        async () => {
          throw new Error("foreign database");
        },
      ),
    ).rejects.toThrow("foreign database");
    expect(mocks.native.execute).not.toHaveBeenCalledWith(
      "SELECT sqlite_version() AS version",
      [],
    );
    expect(mocks.native.close).toHaveBeenCalledOnce();
    expect(mocks.state.journal).toBe("delete");
  });

  it.each(["journal", "sync"])(
    "closes instead of admitting an unapplied %s setting",
    async (setting) => {
      if (setting === "journal") mocks.state.permitJournal = false;
      else {
        mocks.state.synchronous = 1;
        mocks.state.permitSync = false;
      }
      await expect(
        createMobileCacheDatabase(
          "client-read",
          "client-read.sqlite",
          async () => ({}),
        ),
      ).rejects.toThrow("Client cache journal unavailable");
      expect(mocks.native.close).toHaveBeenCalledOnce();
    },
  );
});

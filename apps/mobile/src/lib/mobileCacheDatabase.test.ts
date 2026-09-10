import { beforeEach, describe, expect, it, vi } from "vitest";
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

import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLIENT_CACHE_STORAGE_VERSION,
  ClientReadCache,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import { bindMobileClientReadStorageProbe } from "./clientReadStorageProbe";

const fixture = vi.hoisted(() => ({
  enabled: true,
  open: vi.fn(),
  begin: vi.fn(),
}));
vi.mock("expo-sqlite", () => ({ openDatabaseAsync: fixture.open }));
vi.mock("./previewDiagnostics", () => ({
  get PREVIEW_DIAGNOSTICS_ENABLED() {
    return fixture.enabled;
  },
  beginPreviewDiagnostics: fixture.begin,
}));
const databases: DatabaseSync[] = [];
function nativeDatabase(convert = (value: string) => value) {
  const sqlite = new DatabaseSync(":memory:");
  databases.push(sqlite);
  const bindings = (values: Array<string | number | null>) =>
    values.map((value) => (typeof value === "string" ? convert(value) : value));
  return {
    runAsync: vi.fn(
      async (sql: string, values: Array<string | number | null> = []) =>
        sqlite.prepare(sql).run(...bindings(values)),
    ),
    getAllAsync: vi.fn(
      async (sql: string, values: Array<string | number | null> = []) =>
        sqlite.prepare(sql).all(...bindings(values)),
    ),
    execAsync: vi.fn(async (sql: string) => {
      sqlite.exec(sql);
    }),
    closeAsync: vi.fn(async () => {
      sqlite.close();
    }),
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
let cache: ClientReadCache;
let native: ReturnType<typeof nativeDatabase>;
let handle: { record: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn> };
let stop: (() => void) | undefined;
let started: { current: boolean };
const privateScope =
  "https://private.example?token=private-token:private-account";
const bind = () => {
  stop = bindMobileClientReadStorageProbe(cache, started);
};
const evidence = () =>
  JSON.stringify({
    begin: fixture.begin.mock.calls,
    records: handle.record.mock.calls,
    ends: handle.end.mock.calls,
  });
beforeEach(() => {
  vi.useFakeTimers();
  fixture.enabled = true;
  fixture.open.mockReset();
  fixture.begin.mockReset();
  cache = new ClientReadCache(createMemoryCacheStorage());
  started = { current: false };
  native = nativeDatabase();
  fixture.open.mockResolvedValue(native);
  handle = { record: vi.fn(), end: vi.fn(async () => undefined) };
  fixture.begin.mockReturnValue(handle);
});
afterEach(async () => {
  stop?.();
  stop = undefined;
  cache.dispose();
  await vi.advanceTimersByTimeAsync(0);
  for (const db of databases.splice(0)) if (db.isOpen) db.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Preview native cache storage contract probe", () => {
  it("requires the flag and an eligible scope, opens only an independent memory database, and runs once per root", async () => {
    fixture.enabled = false;
    const subscribe = vi.spyOn(cache, "subscribe");
    bind();
    expect(subscribe).not.toHaveBeenCalled();
    expect(fixture.open).not.toHaveBeenCalled();
    stop?.();
    fixture.enabled = true;
    bind();
    expect(fixture.open).not.toHaveBeenCalled();
    cache.setScope(privateScope);
    await vi.waitFor(() => expect(handle.end).toHaveBeenCalledWith("passed"));
    expect(fixture.open).toHaveBeenCalledExactlyOnceWith(":memory:", {
      useNewConnection: true,
    });
    expect(fixture.begin).toHaveBeenCalledExactlyOnceWith({
      module: "client_cache_storage",
      subjectType: "contract",
      subjectId: "storage-v4",
      observeApiRequests: false,
    });
    expect(native.closeAsync).toHaveBeenCalledOnce();
    cache.setScope("another-private-scope");
    stop?.();
    bind();
    await vi.advanceTimersByTimeAsync(0);
    expect(fixture.open).toHaveBeenCalledOnce();
    expect(evidence()).not.toContain(privateScope);
    expect(evidence()).not.toContain("private-token");
  });

  it.each([false, true])(
    "measures the legacy boundary (%s truncation) and verifies the current real SQLite adapter",
    async (truncate) => {
      native = nativeDatabase((value) =>
        truncate ? value.split("\0", 1)[0] : value,
      );
      fixture.open.mockResolvedValue(native);
      const mutateRealCache = vi.spyOn(cache, "invalidateScope");
      cache.setScope(privateScope);
      bind();
      await vi.waitFor(() => expect(handle.end).toHaveBeenCalledWith("passed"));
      expect(handle.record).toHaveBeenCalledWith("storage.legacy_boundary", {
        measurements: { legacy_collision: truncate, legacy_empty: truncate },
      });
      expect(handle.record).toHaveBeenCalledWith("storage.contract", {
        measurements: {
          storage_version: CLIENT_CACHE_STORAGE_VERSION,
          navigation_generation_stable: true,
          navigation_commit_stored: true,
          other_account_generation_stable: true,
          other_account_entry_retained: true,
          own_invalidation_obsolete: true,
        },
      });
      expect(native.getAllAsync.mock.calls[0]).toEqual([
        "SELECT ? = ? AS collision, hex(?) = '' AS empty",
        [
          '\0["probe-account","navigation"]',
          '\0["probe-account","statistics"]',
          '\0["probe-account","navigation"]',
        ],
      ]);
      expect(mutateRealCache).not.toHaveBeenCalled();
      expect(native.closeAsync).toHaveBeenCalledOnce();
      for (const raw of [
        privateScope,
        "probe-account",
        "storage-probe-v1",
        "directory",
        "SELECT",
        "{}",
      ])
        expect(evidence()).not.toContain(raw);
    },
  );

  it("reports a failing contract rather than assuming generation isolation", async () => {
    native = nativeDatabase((value) =>
      value.startsWith('["client-cache-domain-v2",') ? "" : value,
    );
    fixture.open.mockResolvedValue(native);
    cache.setScope(privateScope);
    bind();
    await vi.waitFor(() => expect(handle.end).toHaveBeenCalledWith("failed"));
    expect(handle.record).toHaveBeenCalledWith(
      "storage.contract",
      expect.objectContaining({
        measurements: expect.objectContaining({
          navigation_generation_stable: false,
          navigation_commit_stored: false,
        }),
      }),
    );
    expect(native.closeAsync).toHaveBeenCalledOnce();
  });

  it("unsubscribes without starting native work when cancelled before admission", async () => {
    bind();
    stop?.();
    cache.setScope(privateScope);
    await vi.advanceTimersByTimeAsync(0);
    expect(fixture.open).not.toHaveBeenCalled();
    expect(fixture.begin).not.toHaveBeenCalled();
  });

  it.each(["unmount", "scope_change"])(
    "does not publish late native work after %s and still closes its owned connection",
    async (reason) => {
      const opening = deferred<typeof native>();
      fixture.open.mockReturnValue(opening.promise);
      cache.setScope(privateScope);
      bind();
      await vi.waitFor(() => expect(fixture.open).toHaveBeenCalledOnce());
      if (reason === "unmount") stop?.();
      else cache.setScope("private-other-account");
      expect(handle.end).toHaveBeenCalledExactlyOnceWith(
        reason === "unmount" ? "cancelled" : "scope_changed",
      );
      opening.resolve(native);
      await vi.waitFor(() => expect(native.closeAsync).toHaveBeenCalledOnce());
      expect(handle.record).not.toHaveBeenCalled();
      expect(handle.end).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("bounds observer time to 15 seconds without closing in-flight work or publishing its late result", async () => {
    const legacy = deferred<Array<{ collision: number; empty: number }>>();
    native.getAllAsync.mockReturnValueOnce(legacy.promise);
    cache.setScope(privateScope);
    const beganAt = Date.now();
    bind();
    await vi.waitFor(() => expect(native.getAllAsync).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(14_999 - (Date.now() - beganAt));
    expect(handle.end).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(handle.end).toHaveBeenCalledExactlyOnceWith("timeout");
    expect(handle.record).toHaveBeenCalledExactlyOnceWith("storage.timeout", {
      measurements: { deadline_ms: 15_000 },
    });
    expect(native.closeAsync).not.toHaveBeenCalled();
    legacy.resolve([{ collision: 1, empty: 1 }]);
    await vi.waitFor(() => expect(native.closeAsync).toHaveBeenCalledOnce());
    expect(handle.record).toHaveBeenCalledOnce();
    expect(handle.end).toHaveBeenCalledOnce();
  });

  it("contains native and upload failures without logging error messages or synthetic payloads", async () => {
    native.getAllAsync.mockRejectedValueOnce(
      new Error("private-token /private/cache.sqlite payload-secret"),
    );
    handle.end.mockRejectedValueOnce(new Error("private-upload-secret"));
    cache.setScope(privateScope);
    expect(() => bind()).not.toThrow();
    await vi.waitFor(() => expect(handle.end).toHaveBeenCalledWith("failed"));
    expect(native.closeAsync).toHaveBeenCalledOnce();
    expect(handle.record).toHaveBeenCalledExactlyOnceWith("storage.failure", {
      dimensions: { error_kind: "UNKNOWN" },
    });
    for (const secret of [
      "private-token",
      "cache.sqlite",
      "payload-secret",
      "private-upload-secret",
      privateScope,
    ])
      expect(evidence()).not.toContain(secret);
  });

  it("contains a failed native open without touching or closing another database", async () => {
    fixture.open.mockRejectedValueOnce(new Error("private-native-path"));
    cache.setScope(privateScope);
    bind();
    await vi.waitFor(() =>
      expect(handle.end).toHaveBeenCalledExactlyOnceWith("failed"),
    );
    expect(native.getAllAsync).not.toHaveBeenCalled();
    expect(native.closeAsync).not.toHaveBeenCalled();
    expect(evidence()).not.toContain("private-native-path");
  });

  it.each(["unavailable", "throwing"])(
    "does not start native work when the diagnostic owner is %s",
    async (mode) => {
      fixture.begin.mockImplementationOnce(() => {
        if (mode === "throwing") throw new Error("private-begin-error");
        return null;
      });
      bind();
      expect(() => cache.setScope(privateScope)).not.toThrow();
      await vi.advanceTimersByTimeAsync(0);
      expect(fixture.open).not.toHaveBeenCalled();
      expect(handle.end).not.toHaveBeenCalled();
    },
  );

  it("contains synchronous recorder failures and still closes the independent connection", async () => {
    handle.record.mockImplementation(() => {
      throw new Error("private-record-error");
    });
    handle.end.mockImplementation(() => {
      throw new Error("private-end-error");
    });
    cache.setScope(privateScope);
    expect(() => bind()).not.toThrow();
    await vi.waitFor(() => expect(native.closeAsync).toHaveBeenCalledOnce());
    expect(handle.end).toHaveBeenCalledExactlyOnceWith("passed");
    expect(evidence()).not.toContain("private-record-error");
    expect(evidence()).not.toContain("private-end-error");
  });
});

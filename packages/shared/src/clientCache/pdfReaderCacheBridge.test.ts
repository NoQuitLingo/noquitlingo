import { afterEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import {
  createPdfReaderCacheHost,
  type PdfCacheHostMessage,
} from "./pdfReaderCacheBridge";
import { createMemoryCacheStorage } from "./memoryStorage";
import { ClientReadCache } from "./clientReadCache";
import { createCacheKey, utf8ByteLength } from "./identity";
import { CLIENT_CACHE_LIMITS } from "./policies";
import {
  createSqliteCacheStorage,
  type CacheSqlDatabase,
} from "./sqliteStorage";
import type { CacheEntry, ClientCacheStorage } from "./types";
import {
  unwrapPdfReaderMessage,
  wrapPdfReaderMessage,
  type PdfReaderSession,
} from "../utils/pdfReaderSession";

const now = 10_000;
const session = {
  version: 1 as const,
  id: "native-session-0001",
  scope: '["https://native.test","account-a"]',
  sourceId: "pdf:book:0",
  baseUrl: "https://native.test",
  displayUntil: 100_000,
};
const manifest = {
  id: session.sourceId,
  source_type: "pdf",
  title: "Owned PDF",
  metadata: {
    document_revision: `sha256:${"a".repeat(64)}`,
    page_count: 1,
    page_refs: [{ index: 0, asset_path: "pages/0" }],
  },
};
const key = createCacheKey({
  domain: "visual-content",
  representation: "pdf-manifest-v1",
  id: session.sourceId,
  parameters: {},
});
function entry(extra: Partial<CacheEntry> = {}): CacheEntry {
  const payload = JSON.stringify(manifest);
  return {
    schema: 1,
    scope: session.scope,
    key,
    domain: "visual-content",
    representation: "pdf-manifest-v1",
    payload,
    bytes: utf8ByteLength(payload),
    validatedAt: now,
    accessedAt: now,
    retainUntil: now + 100_000,
    ...extra,
  };
}
const retainedSession: PdfReaderSession = {
  ...session,
  version: 2,
  displayUntil: null,
  admission: "retained-local",
};
function setup(
  storage: ClientCacheStorage = createMemoryCacheStorage(),
  readerSession: PdfReaderSession = session,
  clock: () => number = () => now,
) {
  const replies: PdfCacheHostMessage[] = [];
  const options = {
    session: readerSession,
    isCurrent: vi.fn(() => true),
    canRestore: vi.fn(() => true),
    getStorage: vi.fn(async () => storage),
    invalidate: vi.fn(async () => {
      await storage.invalidate(session.scope, ["visual-content"]);
      return true;
    }),
    postMessage: (message: PdfCacheHostMessage) => replies.push(message),
    now: clock,
  };
  const host = createPdfReaderCacheHost(options);
  let serial = 0;
  const send = async (fields: Record<string, unknown>) => {
    const requestId = ++serial;
    host.handle({
      type: "PDF_CACHE_REQUEST",
      requestId,
      expiresAt: options.now() + 1_500,
      ...fields,
    });
    await vi.waitFor(() =>
      expect(
        replies.find(
          (reply) =>
            reply.type === "PDF_CACHE_RESULT" && reply.requestId === requestId,
        ),
      ).toBeDefined(),
    );
    return replies.find(
      (reply) =>
        reply.type === "PDF_CACHE_RESULT" && reply.requestId === requestId,
    ) as Extract<PdfCacheHostMessage, { type: "PDF_CACHE_RESULT" }>;
  };
  return { host, options, replies, send, storage };
}
afterEach(() => vi.restoreAllMocks());

describe("session-owned PDF cache host", () => {
  it("keeps retained manifest read/commit/preview after days without renewing validation age", async () => {
    let clock = now;
    const state = setup(
      createMemoryCacheStorage(),
      retainedSession,
      () => clock,
    );
    const etag = `"${"a".repeat(64)}"`;
    const retained = entry({
      etag,
      retainUntil: now,
      retention: {
        kind: "revision",
        key: `visual-manifest/${encodeURIComponent(session.sourceId)}/v1`,
        revision: manifest.metadata.document_revision,
        etag,
      },
    });
    expect(
      await state.send({ operation: "commit", entry: retained, generation: 0 }),
    ).toMatchObject({ ok: true, result: { status: "stored" } });
    clock += 7 * 86_400_000;
    expect(await state.send({ operation: "read", key })).toMatchObject({
      ok: true,
      result: {
        entry: {
          validatedAt: now,
          retainUntil: now,
          retention: retained.retention,
        },
      },
    });
    expect(await state.host.restoreManifest("en-US")).toEqual(manifest);
    expect(
      (await state.storage.read(session.scope, key, clock)).entry?.validatedAt,
    ).toBe(now);
    expect(
      await state.send({ operation: "commit", entry: retained, generation: 0 }),
    ).toMatchObject({ ok: true, result: { status: "stored" } });
    const snapshot = await state.storage.read(session.scope, key, clock);
    expect(snapshot.entry).toMatchObject({
      validatedAt: clock,
      retainUntil: clock,
    });
    state.options.canRestore.mockReturnValue(false);
    state.options.getStorage.mockClear();
    expect(await state.host.restoreManifest("en-US")).toBeNull();
    expect(await state.send({ operation: "read", key })).toMatchObject({
      ok: false,
    });
    expect(state.options.getStorage).not.toHaveBeenCalled();
    state.options.canRestore.mockReturnValue(true);
    state.options.isCurrent.mockReturnValue(false);
    expect(await state.host.restoreManifest("en-US")).toBeNull();
    state.host.handle({
      type: "PDF_CACHE_REQUEST",
      requestId: 6,
      expiresAt: clock + 1_500,
      operation: "commit",
      entry: retained,
      generation: 0,
    });
    await Promise.resolve();
    expect(state.options.getStorage).not.toHaveBeenCalled();
    expect(state.replies).toHaveLength(4);
    state.host.dispose();
  });
  it("rejects retained foreign envelopes and manifest identities after days", async () => {
    const clock = now + 7 * 86_400_000;
    const state = setup(
      createMemoryCacheStorage(),
      retainedSession,
      () => clock,
    );
    for (const patch of [
      { scope: "bob" },
      { sourceId: "pdf:other:0" },
      { id: "other-session-0001" },
    ]) {
      const packet = {
        type: "PDF_CACHE_REQUEST",
        requestId: 1,
        operation: "read",
        key,
        expiresAt: clock + 1_500,
      };
      expect(
        state.host.handle(
          unwrapPdfReaderMessage(
            wrapPdfReaderMessage({ ...retainedSession, ...patch }, packet),
            retainedSession,
          ),
        ),
      ).toBe(false);
    }
    for (const override of [
      { scope: "bob" },
      { key: key.replace("pdf:book:0", "pdf:other:0") },
      { payload: JSON.stringify({ ...manifest, id: "pdf:other:0" }) },
    ]) {
      expect(
        await state.send({
          operation: "commit",
          entry: entry(override),
          generation: 0,
        }),
      ).toMatchObject({ ok: false });
    }
    expect(await state.storage.usage()).toEqual({ entries: 0, bytes: 0 });
    state.host.dispose();
  });
  it("refuses an expired leased host before opening storage", async () => {
    const state = setup(
      createMemoryCacheStorage(),
      session,
      () => session.displayUntil,
    );
    expect(await state.host.restoreManifest("en-US")).toBeNull();
    state.host.handle({
      type: "PDF_CACHE_REQUEST",
      requestId: 1,
      operation: "read",
      key,
      expiresAt: session.displayUntil + 1_500,
    });
    await Promise.resolve();
    expect(state.options.getStorage).not.toHaveBeenCalled();
    expect(state.replies).toEqual([]);
    state.host.dispose();
  });
  it("restores a preview manifest through the same admitted storage without transport or age renewal", async () => {
    const state = setup();
    await state.storage.commit(entry(), 0, CLIENT_CACHE_LIMITS, now);
    expect(await state.host.restoreManifest("en-US")).toEqual(manifest);
    expect(state.replies).toEqual([]);
    expect(
      (await state.storage.read(session.scope, key, now)).entry?.validatedAt,
    ).toBe(now);
    expect(await state.host.restoreManifest("zh-CN")).toEqual(manifest);
    state.host.dispose();
  });
  it.each(["future", "expired", "malformed", "foreign"])(
    "does not restore a %s preview manifest",
    async (kind) => {
      const unsafe = entry(
        kind === "future"
          ? { validatedAt: now + 1 }
          : kind === "expired"
            ? { retainUntil: now }
            : kind === "foreign"
              ? { scope: "another-account" }
              : { payload: "invalid JSON" },
      );
      const state = setup({
        ...createMemoryCacheStorage(),
        read: async () => ({ generation: 0, entry: unsafe }),
      });
      expect(await state.host.restoreManifest("en-US")).toBeNull();
      expect(state.replies).toEqual([]);
      state.host.dispose();
    },
  );
  it("allows stale display-eligible preview metadata, but not data beyond the display window", async () => {
    const timestamp = 1_000_000_000;
    let age = CLIENT_CACHE_LIMITS.domains["visual-content"].freshMs + 1;
    const storage = {
      ...createMemoryCacheStorage(),
      read: async () => ({
        generation: 0,
        entry: entry({
          validatedAt: timestamp - age,
          retainUntil: timestamp + 100_000,
        }),
      }),
    };
    const host = createPdfReaderCacheHost({
      session: { ...session, displayUntil: timestamp + 100_000 },
      now: () => timestamp,
      isCurrent: () => true,
      canRestore: () => true,
      getStorage: async () => storage,
      invalidate: async () => true,
      postMessage: vi.fn(),
    });
    expect(await host.restoreManifest("en-US")).toEqual(manifest);
    age = CLIENT_CACHE_LIMITS.domains["visual-content"].displayMs;
    expect(await host.restoreManifest("en-US")).toBeNull();
    host.dispose();
  });
  it("fences native preview restoration after denial or retirement", async () => {
    const state = setup();
    await state.storage.commit(entry(), 0, CLIENT_CACHE_LIMITS, now);
    state.options.canRestore.mockReturnValue(false);
    expect(await state.host.restoreManifest("en-US")).toBeNull();
    expect(state.options.getStorage).not.toHaveBeenCalled();
    state.options.canRestore.mockReturnValue(true);
    state.options.isCurrent.mockReturnValue(false);
    expect(await state.host.restoreManifest("en-US")).toBeNull();
    state.options.isCurrent.mockReturnValue(true);
    state.host.dispose();
    expect(await state.host.restoreManifest("en-US")).toBeNull();
  });
  it("contains native transport exceptions and releases the completed slot", async () => {
    const state = setup();
    state.options.postMessage = vi.fn(() => {
      throw new Error("native view gone");
    });
    state.host.handle({
      type: "PDF_CACHE_REQUEST",
      requestId: 1,
      expiresAt: now + 1000,
      operation: "read",
      key,
    });
    await vi.waitFor(() =>
      expect(state.options.postMessage).toHaveBeenCalledTimes(1),
    );
    state.options.postMessage = (message) => state.replies.push(message);
    state.host.handle({
      type: "PDF_CACHE_REQUEST",
      requestId: 2,
      expiresAt: now + 1000,
      operation: "read",
      key,
    });
    await vi.waitFor(() =>
      expect(state.replies).toContainEqual({
        type: "PDF_CACHE_RESULT",
        requestId: 2,
        ok: true,
        result: { entry: null, generation: 0 },
      }),
    );
  });
  it("round trips the projected manifest through real SQLite and keeps its generation fence", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const connection = {
      run: async (
        sql: string,
        values: readonly (string | number | null)[] = [],
      ) => {
        sqlite.prepare(sql).run(...values);
      },
      all: async <T>(
        sql: string,
        values: readonly (string | number | null)[] = [],
      ) => sqlite.prepare(sql).all(...values) as T[],
    };
    const driver: CacheSqlDatabase = {
      ...connection,
      async transaction(work) {
        sqlite.exec("BEGIN IMMEDIATE");
        try {
          const result = await work(connection);
          sqlite.exec("COMMIT");
          return result;
        } catch (error) {
          sqlite.exec("ROLLBACK");
          throw error;
        }
      },
    };
    try {
      const state = setup(await createSqliteCacheStorage(driver));
      const first = await state.send({ operation: "read", key });
      expect(first).toMatchObject({
        ok: true,
        result: { entry: null, generation: 0 },
      });
      expect(
        await state.send({
          operation: "commit",
          entry: entry({
            bytes: 999,
            validatedAt: 1,
            accessedAt: -1,
            retainUntil: Number.MAX_SAFE_INTEGER,
          }),
          generation: 0,
        }),
      ).toMatchObject({ ok: true, result: { status: "stored" } });
      // Recreating the host/storage adapter uses the same native-owned database.
      state.host.dispose();
      const restored = setup(await createSqliteCacheStorage(driver));
      expect(await restored.send({ operation: "read", key })).toMatchObject({
        ok: true,
        result: {
          entry: {
            payload: entry().payload,
            bytes: entry().bytes,
            validatedAt: now,
            accessedAt: now,
            retainUntil:
              now + CLIENT_CACHE_LIMITS.domains["visual-content"].retainMs,
          },
        },
      });
      await restored.send({ operation: "invalidate" });
      expect(
        await restored.send({
          operation: "commit",
          entry: entry(),
          generation: 0,
        }),
      ).toMatchObject({ ok: true, result: { status: "obsolete" } });
    } finally {
      sqlite.close();
    }
  });

  it.each([
    { key: key.replace("pdf:book:0", "pdf:other:0") },
    { scope: '["https://native.test","account-b"]' },
    { domain: "dictionary" },
    {
      payload: JSON.stringify({ ...manifest, access_token: "not-persistable" }),
    },
    {
      payload: JSON.stringify({
        ...manifest,
        metadata: { ...manifest.metadata, progress: 3 },
      }),
    },
    { etag: "bad\r\nvalidator" },
    { needsRevalidation: "true" },
  ])("rejects a foreign or non-projected write (%j)", async (override) => {
    const state = setup();
    expect(
      await state.send({
        operation: "commit",
        entry: entry(override as Partial<CacheEntry>),
        generation: 0,
      }),
    ).toMatchObject({ ok: false });
    expect(await state.storage.usage()).toEqual({ entries: 0, bytes: 0 });
  });

  it("carries pending revalidation through native read and commit without losing retained display", async () => {
    const state = setup();
    const etag = `"${"a".repeat(64)}"`;
    const retained = entry({
      etag,
      retainUntil: now,
      retention: {
        kind: "revision",
        key: `visual-manifest/${encodeURIComponent(session.sourceId)}/v1`,
        revision: manifest.metadata.document_revision,
        etag,
      },
    });
    expect(
      await state.send({ operation: "commit", entry: retained, generation: 0 }),
    ).toMatchObject({ ok: true, result: { status: "stored" } });
    await state.storage.invalidate(
      session.scope,
      ["visual-content"],
      undefined,
      "refresh",
    );
    const snapshot = await state.storage.read(session.scope, key, now);
    expect(await state.send({ operation: "read", key })).toMatchObject({
      ok: true,
      result: { entry: { needsRevalidation: true, validatedAt: now, etag } },
    });
    expect(await state.host.restoreManifest("en-US")).toEqual(manifest);
    expect(
      await state.send({
        operation: "commit",
        entry: snapshot.entry,
        generation: snapshot.generation,
      }),
    ).toMatchObject({ ok: true, result: { status: "stored" } });
    expect(
      (await state.storage.read(session.scope, key, now)).entry
        ?.needsRevalidation,
    ).toBe(true);
    expect(
      await state.send({
        operation: "commit",
        entry: retained,
        generation: snapshot.generation,
      }),
    ).toMatchObject({ ok: true, result: { status: "stored" } });
    expect(
      (await state.storage.read(session.scope, key, now)).entry
        ?.needsRevalidation,
    ).not.toBe(true);
    state.host.dispose();
  });

  it("honors no-store instead of extending retention at the native boundary", async () => {
    const state = setup();
    await state.send({ operation: "commit", entry: entry(), generation: 0 });
    await state.send({
      operation: "commit",
      entry: entry({ retainUntil: now }),
      generation: 0,
    });
    expect(await state.send({ operation: "read", key })).toMatchObject({
      result: { entry: null },
    });
  });

  it("bounds unfinished native opens, rejects expired packets and drops all retired completions", async () => {
    const state = setup();
    let release!: (storage: ClientCacheStorage) => void;
    state.options.getStorage.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const opens: Array<(storage: ClientCacheStorage) => void> = [];
    for (let requestId = 1; requestId <= 5; requestId++) {
      state.host.handle({
        type: "PDF_CACHE_REQUEST",
        requestId,
        expiresAt: now + 1000,
        operation: "read",
        key,
      });
      if (requestId <= 4) opens.push(release);
    }
    expect(state.options.getStorage).toHaveBeenCalledTimes(4);
    expect(state.replies).toEqual([
      { type: "PDF_CACHE_RESULT", requestId: 5, ok: false },
    ]);
    state.host.handle({
      type: "PDF_CACHE_REQUEST",
      requestId: 6,
      expiresAt: now - 1,
      operation: "read",
      key,
    });
    expect(state.replies.at(-1)).toMatchObject({ requestId: 6, ok: false });
    state.host.dispose();
    opens.forEach((resolve) => resolve(state.storage));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(state.replies).toHaveLength(2);
  });

  it("never bypasses a pending/failed owner clear, and still permits a recovery clear", async () => {
    const state = setup();
    const owner = new ClientReadCache(state.storage);
    owner.setScope(session.scope);
    state.options.canRestore.mockImplementation(() =>
      owner.canRestoreScope(session.scope),
    );
    const failure = vi
      .spyOn(state.storage, "invalidate")
      .mockRejectedValueOnce(new Error("native disk failure"));
    const clear = owner.invalidate();
    expect(owner.canRestoreScope(session.scope)).toBe(false);
    expect(await clear).toBe(false);
    expect(await state.send({ operation: "read", key })).toMatchObject({
      ok: false,
    });
    expect(state.options.getStorage).not.toHaveBeenCalled();
    failure.mockRestore();
    state.options.invalidate.mockImplementation(() => owner.invalidate());
    expect(await state.send({ operation: "invalidate" })).toMatchObject({
      ok: true,
    });
    expect(owner.canRestoreScope(session.scope)).toBe(true);
    owner.dispose();
  });
});

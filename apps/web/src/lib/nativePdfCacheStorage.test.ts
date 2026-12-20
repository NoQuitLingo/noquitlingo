// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createMemoryCacheStorage,
  createPdfReaderCacheHost,
  createCacheKey,
  ClientReadCache,
  pdfManifestResource,
  CLIENT_CACHE_LIMITS,
  PDF_PAGE_PART_BYTES,
  type CacheEntry,
} from "@lumoralingo/shared/client-cache";
import {
  unwrapPdfReaderMessage,
  wrapPdfReaderMessage,
  type PdfReaderSession,
} from "@lumoralingo/shared/pdf-reader";
import { createNativePdfCacheStorage } from "./nativePdfCacheStorage";

const native = vi.hoisted(() => ({
  active: true,
  session: null as PdfReaderSession | null,
  listeners: new Set<() => void>(),
}));
vi.mock("./nativePdfSession", () => ({
  getNativePdfSession: () => native.session,
  isNativePdfSessionActive: () => native.active,
  subscribeNativePdfSession: (listener: () => void) => {
    native.listeners.add(listener);
    return () => native.listeners.delete(listener);
  },
}));
const session = {
  version: 1 as const,
  id: "native-session-0001",
  scope: '["https://native.test","account-a"]',
  sourceId: "pdf:book:0",
  baseUrl: "https://native.test",
  displayUntil: Number.MAX_SAFE_INTEGER,
};
const key = createCacheKey({
  domain: "visual-content",
  representation: "pdf-manifest-v1",
  id: session.sourceId,
  parameters: {},
});
beforeEach(() => {
  native.active = true;
  native.session = session;
  window.ReactNativeWebView = { postMessage: vi.fn() };
});
afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  delete window.ReactNativeWebView;
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const deliver = (message: unknown, owner: PdfReaderSession = session) =>
  window.dispatchEvent(
    new MessageEvent("message", { data: wrapPdfReaderMessage(owner, message) }),
  );

describe("embedded PDF native storage transport", () => {
  it("keeps retained local cache operations admitted across days with isolated envelopes and bounded requests", async () => {
    vi.useFakeTimers();
    const owner: PdfReaderSession = {
      ...session,
      version: 2,
      displayUntil: null,
      admission: "retained-local",
    };
    native.session = owner;
    const storage = createNativePdfCacheStorage(owner);
    const post = vi.mocked(window.ReactNativeWebView!.postMessage);
    const revision = `sha256:${"a".repeat(64)}`,
      etag = `"${"a".repeat(64)}"`;
    const payload = JSON.stringify({
      id: owner.sourceId,
      source_type: "pdf",
      title: "Retained PDF",
      metadata: {
        document_revision: revision,
        page_count: 1,
        page_refs: [{ index: 0, asset_path: "pages/0" }],
      },
    });
    const entry: CacheEntry = {
      schema: 1,
      scope: owner.scope,
      key,
      domain: "visual-content",
      representation: "pdf-manifest-v1",
      payload,
      bytes: new TextEncoder().encode(payload).length,
      validatedAt: Date.now(),
      accessedAt: Date.now(),
      retainUntil: Date.now(),
      etag,
      retention: {
        kind: "revision",
        key: `visual-manifest/${encodeURIComponent(owner.sourceId)}/v1`,
        revision,
        etag,
      },
    };
    await vi.advanceTimersByTimeAsync(3 * 86_400_000);
    const read = storage.read(owner.scope, key, Date.now());
    const response = {
      type: "PDF_CACHE_RESULT",
      requestId: 1,
      ok: true,
      result: { entry, generation: 2 },
    };
    const resolved = vi.fn();
    const result = read.then(resolved);
    for (const foreign of [
      { ...owner, scope: "other" },
      { ...owner, sourceId: "pdf:other:0" },
      { ...owner, id: "old-reader-session-01" },
    ])
      deliver(response, foreign);
    await Promise.resolve();
    expect(resolved).not.toHaveBeenCalled();
    const packet = JSON.parse(post.mock.calls[0][0]);
    expect(packet.version).toBe(1);
    expect(packet.message.expiresAt).toBe(Date.now() + 1_500);
    deliver(response, owner);
    await result;
    expect(resolved).toHaveBeenCalledWith({ entry, generation: 2 });
    await vi.advanceTimersByTimeAsync(2 * 86_400_000);
    const commit = storage.commit(entry, 2, CLIENT_CACHE_LIMITS, Date.now());
    expect(JSON.parse(post.mock.calls[1][0]).message).toMatchObject({
      operation: "commit",
      entry,
      generation: 2,
    });
    deliver(
      {
        type: "PDF_CACHE_RESULT",
        requestId: 2,
        ok: true,
        result: { status: "stored", evicted: 0 },
      },
      owner,
    );
    expect(await commit).toEqual({ status: "stored", evicted: 0 });
    const invalidate = storage.invalidate(owner.scope, ["visual-content"]);
    deliver(
      { type: "PDF_CACHE_RESULT", requestId: 3, ok: true, result: null },
      owner,
    );
    await invalidate;
    await expect(storage.read("other", key, Date.now())).rejects.toThrow(
      "unavailable",
    );
    const stalled = expect(
      storage.read(owner.scope, key, Date.now()),
    ).rejects.toThrow("unavailable");
    await vi.advanceTimersByTimeAsync(1_501);
    await stalled;
    expect(vi.getTimerCount()).toBe(0);
    native.session = { ...owner, id: "replacement-session-01" };
    await expect(storage.read(owner.scope, key, Date.now())).rejects.toThrow(
      "unavailable",
    );
    storage.dispose();
  });

  it("joins the boot read once and never reuses a snapshot across invalidation", async () => {
    const storage = createNativePdfCacheStorage(session);
    const post = vi.mocked(window.ReactNativeWebView!.postMessage);
    const reply = (requestId: number, generation: number) =>
      deliver({
        type: "PDF_CACHE_RESULT",
        requestId,
        ok: true,
        result: { entry: null, generation },
      });
    storage.prime(key);
    expect(post).toHaveBeenCalledOnce();
    const first = storage.read(session.scope, key, Date.now());
    reply(1, 5);
    expect((await first).generation).toBe(5);
    storage.prime(key);
    reply(2, 5);
    deliver({
      type: "PDF_CACHE_INVALIDATED",
      change: { scope: session.scope, reason: "forbidden" },
    });
    const after = storage.read(session.scope, key, Date.now());
    reply(3, 6);
    expect((await after).generation).toBe(6);
    expect(post).toHaveBeenCalledTimes(3);
  });

  it("persists and restores through the host, with no browser IndexedDB and no network on a fresh read", async () => {
    const disk = createMemoryCacheStorage();
    // Force a second packet and a non-aligned final slice.
    const png = atob("iVBORw0KGgoAAAAN").padEnd(PDF_PAGE_PART_BYTES + 7, "\0");
    const readPagePart = vi.fn(
      async (_revision: string, _page: number, offset: number) => ({
        size: png.length,
        data: btoa(png.slice(offset, offset + PDF_PAGE_PART_BYTES)),
      }),
    );
    const host = createPdfReaderCacheHost({
      readPagePart,
      session,
      isCurrent: () => native.active,
      canRestore: () => true,
      getStorage: async () => disk,
      invalidate: async () => {
        await disk.invalidate(session.scope, ["visual-content"]);
        return true;
      },
      postMessage: deliver,
    });
    window.ReactNativeWebView!.postMessage = (packet) => {
      host.handle(unwrapPdfReaderMessage(packet, session));
    };
    const resource = pdfManifestResource(
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              id: session.sourceId,
              source_type: "pdf",
              title: "Native cached title",
              metadata: {
                document_revision: `sha256:${"a".repeat(64)}`,
                page_count: 1,
                page_refs: [{ index: 0, asset_path: "pages/0" }],
              },
            }),
          ),
      ),
      session.sourceId,
      "en-US",
    );
    const storage = createNativePdfCacheStorage(session);
    const cache = new ClientReadCache(storage);
    cache.setScope(session.scope);
    expect(await cache.read(resource)).toMatchObject({ source: "network" });
    const fetch = vi.spyOn(resource, "fetch");
    expect(await cache.read(resource)).toMatchObject({
      source: "disk",
      data: { title: "Native cached title" },
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(await disk.usage()).toMatchObject({ entries: 1 });
    const revision = `sha256:${"a".repeat(64)}`;
    const { signal } = new AbortController();
    expect(
      await storage.readPage(`sha256:${"b".repeat(64)}`, 0, signal),
    ).toBeNull();
    expect(await storage.readPage(revision, 1, signal)).toBeNull();
    expect(readPagePart).not.toHaveBeenCalled();
    expect(await storage.readPage(revision, 0, signal)).toMatchObject({
      type: "image/png",
      size: png.length,
    });
    await disk.invalidate(session.scope, ["visual-content"]);
    expect(await storage.readPage(revision, 0, signal)).toBeNull();
    expect(readPagePart).toHaveBeenCalledTimes(2);
    cache.dispose();
    host.dispose();
  });

  it("rejects foreign scopes, ignores A-B-A replies, and fails all pending requests at retirement", async () => {
    const storage = createNativePdfCacheStorage(session);
    await expect(storage.read("account-b", key, Date.now())).rejects.toThrow(
      "unavailable",
    );
    expect(window.ReactNativeWebView!.postMessage).not.toHaveBeenCalled();
    const read = storage.read(session.scope, key, Date.now());
    const rejected = expect(read).rejects.toThrow("unavailable");
    deliver(
      {
        type: "PDF_CACHE_RESULT",
        requestId: 1,
        ok: true,
        result: { entry: null, generation: 0 },
      },
      { ...session, id: "previous-session-01" },
    );
    native.active = false;
    native.listeners.forEach((listener) => listener());
    await rejected;
    native.active = true;
    deliver({
      type: "PDF_CACHE_RESULT",
      requestId: 1,
      ok: true,
      result: { entry: null, generation: 0 },
    });
    await expect(storage.read(session.scope, key, Date.now())).rejects.toThrow(
      "unavailable",
    );
  });

  it("bounds missing-host requests and releases their slots on the fixed deadline", async () => {
    vi.useFakeTimers();
    const storage = createNativePdfCacheStorage(session);
    const reads = Array.from({ length: 5 }, () =>
      storage.read(session.scope, key, Date.now()),
    );
    const results = Promise.allSettled(reads);
    expect(window.ReactNativeWebView!.postMessage).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(
      (await results).every((result) => result.status === "rejected"),
    ).toBe(true);
    const retry = storage.read(session.scope, key, Date.now());
    expect(window.ReactNativeWebView!.postMessage).toHaveBeenCalledTimes(5);
    deliver({
      type: "PDF_CACHE_RESULT",
      requestId: 5,
      ok: true,
      result: { entry: null, generation: 2 },
    });
    await expect(retry).resolves.toEqual({ entry: null, generation: 2 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("forwards native invalidations without echoing a second clear or accepting a foreign account", () => {
    const storage = createNativePdfCacheStorage(session);
    const listener = vi.fn();
    storage.subscribe!(listener);
    deliver({ type: "PDF_CACHE_INVALIDATED", change: { scope: "other" } });
    expect(listener).not.toHaveBeenCalled();
    deliver({
      type: "PDF_CACHE_INVALIDATED",
      change: { scope: session.scope, reason: "forbidden" },
    });
    expect(listener).toHaveBeenCalledWith({
      scope: session.scope,
      domains: ["visual-content"],
      reason: "forbidden",
    });
    expect(window.ReactNativeWebView!.postMessage).not.toHaveBeenCalled();
  });
});

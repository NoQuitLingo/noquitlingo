// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createMemoryCacheStorage,
  createPdfReaderCacheHost,
  createCacheKey,
  ClientReadCache,
  pdfManifestResource,
} from "@lumoralingo/shared/client-cache";
import {
  unwrapPdfReaderMessage,
  wrapPdfReaderMessage,
} from "@lumoralingo/shared";
import { createNativePdfCacheStorage } from "./nativePdfCacheStorage";

const native = vi.hoisted(() => ({
  active: true,
  listeners: new Set<() => void>(),
}));
vi.mock("./nativePdfSession", () => ({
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
  parameters: { locale: "en-US" },
});
beforeEach(() => {
  native.active = true;
  window.ReactNativeWebView = { postMessage: vi.fn() };
});
afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  delete window.ReactNativeWebView;
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const deliver = (message: unknown, owner = session) =>
  window.dispatchEvent(
    new MessageEvent("message", { data: wrapPdfReaderMessage(owner, message) }),
  );

describe("embedded PDF native storage transport", () => {
  it("persists and restores through the host, with no browser IndexedDB and no network on a fresh read", async () => {
    const disk = createMemoryCacheStorage();
    const host = createPdfReaderCacheHost({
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
    const cache = new ClientReadCache(createNativePdfCacheStorage(session));
    cache.setScope(session.scope);
    expect(await cache.read(resource)).toMatchObject({ source: "network" });
    const fetch = vi.spyOn(resource, "fetch");
    expect(await cache.read(resource)).toMatchObject({
      source: "disk",
      data: { title: "Native cached title" },
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(await disk.usage()).toMatchObject({ entries: 1 });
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

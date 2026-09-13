// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPageProgressStore,
  createPdfPageProgressHost,
  pageProgressKey,
  wrapPdfReaderMessage,
  unwrapPdfReaderMessage,
  type PageBookmark,
} from "@lumoralingo/shared";
import { createNativePdfProgressStore } from "./nativePdfProgressStore";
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
  id: "native-bookmark-0001",
  scope: "alice",
  sourceId: "pdf:book:0",
  baseUrl: "https://native.test",
  displayUntil: Number.MAX_SAFE_INTEGER,
};
const bookmark: PageBookmark = {
  schema: 1,
  scope: session.scope,
  sourceType: "pdf",
  sourceId: session.sourceId,
  revision: `sha256:${"a".repeat(64)}`,
  pageCount: 10,
  pageIndex: 5,
  completed: false,
  pending: true,
  baseVersion: null,
  writeId: "navigation",
};
const key = pageProgressKey(bookmark);
beforeEach(() => {
  native.active = true;
  window.ReactNativeWebView = { postMessage: vi.fn() };
});
afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  delete window.ReactNativeWebView;
  vi.useRealTimers();
});
describe("native PDF business progress transport", () => {
  it("keeps progress outside the WebView and restores after its process lifetime", async () => {
    const disk = new Map<string, string>();
    const store = createPageProgressStore({
      getItem: (key) => disk.get(key) ?? null,
      setItem: (key, raw) => {
        disk.set(key, raw);
      },
      keys: () => [...disk.keys()],
    });
    const connect = () => {
      const host = createPdfPageProgressHost({
        session,
        store,
        isCurrent: () => native.active,
        postMessage: (message) =>
          window.dispatchEvent(
            new MessageEvent("message", {
              data: wrapPdfReaderMessage(session, message),
            }),
          ),
      });
      window.ReactNativeWebView!.postMessage = (packet) => {
        host.handle(unwrapPdfReaderMessage(packet, session));
      };
      return { host, client: createNativePdfProgressStore(session) };
    };
    const first = connect();
    expect(
      await first.client.compareAndSet(key, null, JSON.stringify(bookmark)),
    ).toBe(true);
    expect(
      await first.client.compareAndSet(key, null, JSON.stringify(bookmark)),
    ).toBe(false);
    first.client.dispose();
    first.host.dispose();
    const second = connect();
    expect(await second.client.read(key)).toBe(JSON.stringify(bookmark));
    expect(await second.client.keys()).toEqual([key]);
    expect(localStorage.getItem(key)).toBeNull();
    second.client.dispose();
    second.host.dispose();
  });
  it("bounds stalled requests and rejects late replies from retired sessions", async () => {
    vi.useFakeTimers();
    const client = createNativePdfProgressStore(session);
    const read = client.read(key);
    const failure = expect(read).rejects.toThrow("unavailable");
    await vi.advanceTimersByTimeAsync(1_501);
    await failure;
    const pending = client.read(key);
    const retired = expect(pending).rejects.toThrow("unavailable");
    native.active = false;
    native.listeners.forEach((listener) => listener());
    await retired;
    expect(native.listeners.size).toBe(0);
  });
});

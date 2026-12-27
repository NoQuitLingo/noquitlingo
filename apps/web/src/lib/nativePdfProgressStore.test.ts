// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPdfPageProgressHost,
  wrapPdfReaderMessage,
  unwrapPdfReaderMessage,
  type PdfReaderSession,
} from "@noquitlingo/shared/pdf-reader";
import {
  createPageProgressStore,
  pageProgressKey,
  type PageBookmark,
} from "@noquitlingo/shared/page-progress";
import { createNativePdfProgressStore } from "./nativePdfProgressStore";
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
  native.session = session;
  window.ReactNativeWebView = { postMessage: vi.fn() };
});
afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  delete window.ReactNativeWebView;
  vi.useRealTimers();
});
describe("native PDF business progress transport", () => {
  it("reads and writes retained local bookmarks across days without relaxing isolation or request deadlines", async () => {
    vi.useFakeTimers();
    const owner: PdfReaderSession = {
      ...session,
      version: 2,
      displayUntil: null,
      admission: "retained-local",
    };
    native.session = owner;
    const client = createNativePdfProgressStore(owner);
    const deliver = (message: unknown, envelope = owner) =>
      window.dispatchEvent(
        new MessageEvent("message", {
          data: wrapPdfReaderMessage(envelope, message),
        }),
      );
    const post = vi.mocked(window.ReactNativeWebView!.postMessage);
    await vi.advanceTimersByTimeAsync(3 * 86_400_000);
    const read = client.read(key),
      resolved = vi.fn();
    const result = read.then(resolved);
    const response = {
      type: "PDF_PROGRESS_RESULT",
      requestId: 1,
      ok: true,
      result: JSON.stringify(bookmark),
    };
    for (const foreign of [
      { ...owner, scope: "other" },
      { ...owner, sourceId: "pdf:other:0" },
      { ...owner, id: "old-reader-session-01" },
    ])
      deliver(response, foreign);
    await Promise.resolve();
    expect(resolved).not.toHaveBeenCalled();
    expect(JSON.parse(post.mock.calls[0][0])).toMatchObject({
      version: 1,
      message: { expiresAt: Date.now() + 1_500 },
    });
    deliver(response);
    await result;
    expect(resolved).toHaveBeenCalledWith(JSON.stringify(bookmark));
    await vi.advanceTimersByTimeAsync(2 * 86_400_000);
    const save = client.compareAndSet(
      key,
      JSON.stringify(bookmark),
      JSON.stringify({ ...bookmark, pageIndex: 6 }),
    );
    expect(JSON.parse(post.mock.calls[1][0]).message.operation).toBe(
      "compareAndSet",
    );
    deliver({
      type: "PDF_PROGRESS_RESULT",
      requestId: 2,
      ok: true,
      result: true,
    });
    expect(await save).toBe(true);
    const keys = client.keys();
    deliver({
      type: "PDF_PROGRESS_RESULT",
      requestId: 3,
      ok: true,
      result: [key],
    });
    expect(await keys).toEqual([key]);
    const failure = expect(client.read(key)).rejects.toThrow("unavailable");
    await vi.advanceTimersByTimeAsync(1_501);
    await failure;
    expect(vi.getTimerCount()).toBe(0);
    native.session = { ...owner, id: "replacement-session-01" };
    await expect(client.read(key)).rejects.toThrow("unavailable");
    client.dispose();
  });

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
    // A failed native read must not look like an empty store to server resume.
    vi.spyOn(store, "read").mockRejectedValueOnce(new Error("read failed"));
    await expect(second.client.read(key)).rejects.toMatchObject({
      code: "pdf_bookmark_rejected",
    });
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

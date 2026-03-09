import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  batchEventsMock,
  getAccessTokenMock,
  fetchMock,
  windowListeners,
  documentListeners,
} = vi.hoisted(() => ({
  batchEventsMock: vi.fn(async () => ({
    accepted: 1,
    deduped: 0,
    rejected: 0,
    errors: [],
  })),
  getAccessTokenMock: vi.fn(async () => "token-123"),
  fetchMock: vi.fn(async () => ({ ok: true })),
  windowListeners: new Map<string, (event?: Event) => void>(),
  documentListeners: new Map<string, (event?: Event) => void>(),
}));

vi.mock("@nce/api", () => ({
  analyticsApi: {
    batchEvents: batchEventsMock,
  },
  authService: {
    getAccessToken: getAccessTokenMock,
  },
}));

import {
  createAnalyticsTracker,
  type AnalyticsTrackPayload,
} from "./analyticsTracker";

describe("analyticsTracker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    windowListeners.clear();
    documentListeners.clear();
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        setInterval,
        clearInterval,
        addEventListener: (name: string, cb: (event?: Event) => void) => {
          windowListeners.set(name, cb);
        },
        removeEventListener: (name: string) => {
          windowListeners.delete(name);
        },
      },
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: {
        visibilityState: "visible",
        addEventListener: (name: string, cb: (event?: Event) => void) => {
          documentListeners.set(name, cb);
        },
        removeEventListener: (name: string) => {
          documentListeners.delete(name);
        },
      },
    });
  });

  it("flushes when queue reaches batch size", async () => {
    const tracker = createAnalyticsTracker({
      flushIntervalMs: 5000,
      maxBatchSize: 2,
    });

    const payload: AnalyticsTrackPayload = {
      event_name: "reading_word_click",
      module: "reading",
      action: "click",
    };

    tracker.trackEvent(payload);
    tracker.trackEvent(payload);

    await tracker.flushNow();
    expect(batchEventsMock).toHaveBeenCalledTimes(1);
    tracker.dispose();
  });

  it("drains multiple batches during explicit flush", async () => {
    const tracker = createAnalyticsTracker({
      flushIntervalMs: 5000,
      maxBatchSize: 2,
    });

    tracker.trackEvent({
      event_name: "reading_word_click",
      module: "reading",
      action: "click",
    });
    tracker.trackEvent({
      event_name: "reading_word_click",
      module: "reading",
      action: "click",
    });
    tracker.trackEvent({
      event_name: "reading_word_click",
      module: "reading",
      action: "click",
    });

    await tracker.flushNow();

    expect(batchEventsMock).toHaveBeenCalledTimes(2);
    tracker.dispose();
  });

  it("flushes on interval", async () => {
    const tracker = createAnalyticsTracker({
      flushIntervalMs: 1000,
      maxBatchSize: 10,
    });

    tracker.trackEvent({
      event_name: "reading_session_start",
      module: "reading",
      action: "start",
    });

    await vi.advanceTimersByTimeAsync(1000);
    expect(batchEventsMock).toHaveBeenCalledTimes(1);
    tracker.dispose();
  });

  it("uses keepalive fetch when page becomes hidden", async () => {
    const tracker = createAnalyticsTracker({
      flushIntervalMs: 5000,
      maxBatchSize: 10,
    });

    tracker.trackEvent({
      event_name: "reading_session_start",
      module: "reading",
      action: "start",
    });

    Object.defineProperty(globalThis.document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });

    const listener = documentListeners.get("visibilitychange");
    expect(listener).toBeTypeOf("function");
    await listener?.();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    tracker.dispose();
  });

  it("removes visibility and pagehide listeners on dispose", () => {
    const tracker = createAnalyticsTracker({
      flushIntervalMs: 5000,
      maxBatchSize: 10,
    });

    expect(documentListeners.has("visibilitychange")).toBe(true);
    expect(windowListeners.has("pagehide")).toBe(true);

    tracker.dispose();

    expect(documentListeners.has("visibilitychange")).toBe(false);
    expect(windowListeners.has("pagehide")).toBe(false);
  });
});

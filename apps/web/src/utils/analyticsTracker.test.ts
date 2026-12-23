import { beforeEach, describe, expect, it, vi } from "vitest";
import type { loadDesktopSettingsSnapshot } from "./desktopBridge";

const {
  batchEventsMock,
  getAccessTokenMock,
  fetchMock,
  windowListeners,
  documentListeners,
  storage,
  desktopBridgeMock,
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
  storage: new Map<string, string>(),
  desktopBridgeMock: {
    isDesktopRuntime: vi.fn(() => false),
    loadDesktopSettingsSnapshot: vi.fn<typeof loadDesktopSettingsSnapshot>(
      async () => null,
    ),
  },
}));

vi.mock("@noquitlingo/api", () => ({
  analyticsApi: {
    batchEvents: batchEventsMock,
  },
  authService: {
    getAccessToken: getAccessTokenMock,
    captureRuntimeGuard: () => () => true,
    fetchBackend: fetchMock,
  },
}));

vi.mock("./desktopBridge", () => desktopBridgeMock);

import {
  createAnalyticsTracker,
  getAnalyticsTrackerDebugSnapshot,
  type AnalyticsTrackPayload,
} from "./analyticsTracker";

describe("analyticsTracker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    desktopBridgeMock.isDesktopRuntime.mockReturnValue(false);
    desktopBridgeMock.loadDesktopSettingsSnapshot.mockResolvedValue(null);
    windowListeners.clear();
    documentListeners.clear();
    storage.clear();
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
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, value);
        },
        removeItem: (key: string) => {
          storage.delete(key);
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

  it("preserves original source identity in the analytics envelope", async () => {
    const tracker = createAnalyticsTracker({
      flushIntervalMs: 5000,
      maxBatchSize: 10,
    });

    tracker.trackEvent({
      event_name: "review_active_delta",
      module: "review",
      action: "active_delta",
      source_type: "review",
      source_id: "epub:book@u7:4",
      content_id: "321",
    });

    await tracker.flushNow();

    expect(batchEventsMock).toHaveBeenCalledWith({
      events: [
        expect.objectContaining({
          source_type: "review",
          source_id: "epub:book@u7:4",
          content_id: "321",
        }),
      ],
    });
    tracker.dispose();
  });

  it("drops learning content and provider prose at the persistence boundary", async () => {
    const tracker = createAnalyticsTracker({ maxBatchSize: 10 });

    tracker.trackEvent({
      event_name: "lookup_failed",
      module: "lookup",
      action: "fail",
      error_code: "Provider failed with a private API response",
      attributes: {
        sentence_index: 3,
        response: "got_it",
        text: "private term",
        question: "private question",
        providerMessage: "private backend details",
      },
    });
    await tracker.flushNow();

    expect(batchEventsMock).toHaveBeenCalledWith({
      events: [
        expect.objectContaining({
          error_code: "unclassified_error",
          attributes: { sentence_index: 3, response: "got_it" },
        }),
      ],
    });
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

  it("flushes analytics to the active backend in Desktop Local-Only mode", async () => {
    desktopBridgeMock.isDesktopRuntime.mockReturnValue(true);
    desktopBridgeMock.loadDesktopSettingsSnapshot.mockResolvedValue({
      desktopRuntimeMode: "local-only",
    });
    const tracker = createAnalyticsTracker({
      flushIntervalMs: 5000,
      maxBatchSize: 10,
    });

    tracker.trackEvent({
      event_name: "reading_session_start",
      module: "reading",
      action: "start",
    });

    await tracker.flushNow();

    expect(batchEventsMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
    const snapshot = getAnalyticsTrackerDebugSnapshot();
    expect(snapshot.queueLength).toBe(0);
    expect(snapshot.flushHistory[0]).toEqual(
      expect.objectContaining({
        transport: "default",
        success: true,
      }),
    );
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

  it("exposes debug snapshot for queued events and flush history", async () => {
    const tracker = createAnalyticsTracker({
      flushIntervalMs: 5000,
      maxBatchSize: 10,
    });

    tracker.trackEvent({
      event_name: "reading_word_click",
      module: "reading",
      action: "click",
    });

    const queuedSnapshot = getAnalyticsTrackerDebugSnapshot();
    expect(queuedSnapshot.queueLength).toBe(1);
    expect(queuedSnapshot.recentEvents[0]?.event_name).toBe(
      "reading_word_click",
    );

    await tracker.flushNow();

    const flushedSnapshot = getAnalyticsTrackerDebugSnapshot();
    expect(flushedSnapshot.queueLength).toBe(0);
    expect(flushedSnapshot.flushHistory[0]?.success).toBe(true);
    expect(flushedSnapshot.flushHistory[0]?.eventCount).toBe(1);

    tracker.dispose();
  });

  it("hydrates debug event history from persisted storage with latest first", () => {
    storage.set(
      "analytics-tracker-debug-history",
      JSON.stringify({
        recentEvents: [
          {
            event_name: "older_event",
            module: "reading",
            action: "older",
            source: "web",
            event_version: 1,
            client_event_id: "old-1",
            dedupe_key: "old-1",
            attributes: {},
            occurred_at: "2026-03-09T13:00:00.000Z",
          },
        ],
        flushHistory: [],
      }),
    );

    const tracker = createAnalyticsTracker({
      flushIntervalMs: 5000,
      maxBatchSize: 10,
    });

    const snapshot = getAnalyticsTrackerDebugSnapshot();
    expect(snapshot.recentEvents[0]?.event_name).toBe("older_event");

    tracker.trackEvent({
      event_name: "newer_event",
      module: "reading",
      action: "newer",
    });

    const updatedSnapshot = getAnalyticsTrackerDebugSnapshot();
    expect(updatedSnapshot.recentEvents[0]?.event_name).toBe("newer_event");
    expect(updatedSnapshot.recentEvents[1]?.event_name).toBe("older_event");

    tracker.dispose();
  });
});

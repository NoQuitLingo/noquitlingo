import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const analyticsMocks = vi.hoisted(() => ({
  batchEvents: vi.fn(),
  getItem: vi.fn(),
  setItem: vi.fn(),
  removeItem: vi.fn(),
  migrateLegacyStorageKey: vi.fn(),
  resolveScopedPersistenceKey: vi.fn(),
}));

vi.mock("@lumoralingo/api", () => ({
  analyticsApi: {
    batchEvents: analyticsMocks.batchEvents,
  },
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: analyticsMocks.getItem,
    setItem: analyticsMocks.setItem,
    removeItem: analyticsMocks.removeItem,
  },
}));

vi.mock("../lib/persistenceScope", () => ({
  migrateLegacyStorageKey: analyticsMocks.migrateLegacyStorageKey,
  resolveScopedPersistenceKey: analyticsMocks.resolveScopedPersistenceKey,
}));

import { createAnalyticsTracker } from "./analyticsTracker";

function eventPayload(contentId: string) {
  return {
    event_name: "mobile_screen_view",
    module: "navigation",
    action: "screen_view",
    source_type: "mobile_screen",
    content_id: contentId,
  };
}

describe("createAnalyticsTracker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-30T00:00:00.000Z"));
    vi.clearAllMocks();
    analyticsMocks.getItem.mockResolvedValue(null);
    analyticsMocks.setItem.mockResolvedValue(undefined);
    analyticsMocks.removeItem.mockResolvedValue(undefined);
    analyticsMocks.migrateLegacyStorageKey.mockResolvedValue(undefined);
    analyticsMocks.resolveScopedPersistenceKey.mockResolvedValue(
      "mobile:analytics:queue:scoped",
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("backs off after auth failures instead of retrying every flush tick", async () => {
    const tracker = createAnalyticsTracker({
      authFailureBackoffMs: 60000,
      flushIntervalMs: 5000,
      maxBatchSize: 10,
    });
    const authError = Object.assign(new Error("Not authenticated"), {
      status: 401,
    });
    analyticsMocks.batchEvents
      .mockRejectedValueOnce(authError)
      .mockResolvedValue({
        accepted: 2,
        deduped: 0,
        rejected: 0,
        errors: [],
      });

    tracker.trackEvent(eventPayload("settings"));

    await tracker.flushNow();
    expect(analyticsMocks.batchEvents).toHaveBeenCalledTimes(1);

    tracker.trackEvent(eventPayload("reading"));
    await tracker.flushNow();

    expect(analyticsMocks.batchEvents).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60000);
    await tracker.flushNow();

    expect(analyticsMocks.batchEvents).toHaveBeenCalledTimes(2);

    tracker.dispose();
  });
});

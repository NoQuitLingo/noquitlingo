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

vi.mock("../lib/mmkvStorage", () => ({
  mobileStorageAsync: {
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

  it("hydrates and preserves source identity for persisted review events", async () => {
    analyticsMocks.getItem.mockResolvedValue(
      JSON.stringify([
        {
          event_name: "review_active_delta",
          module: "review",
          action: "active_delta",
          source: "mobile",
          source_type: "review",
          source_id: "epub:book@u7:4",
          content_id: "321",
          event_version: 2,
          client_event_id: "event-1",
          dedupe_key: "event-1",
          attributes: {},
          occurred_at: "2026-06-30T00:00:00.000Z",
        },
      ]),
    );
    analyticsMocks.batchEvents.mockResolvedValue({
      accepted: 1,
      deduped: 0,
      rejected: 0,
      errors: [],
    });
    const tracker = createAnalyticsTracker();

    await tracker.flushNow();

    expect(analyticsMocks.batchEvents).toHaveBeenCalledWith({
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

  it("sanitizes restored and newly queued analytics before persistence", async () => {
    analyticsMocks.getItem.mockResolvedValue(
      JSON.stringify([
        {
          ...eventPayload("reading"),
          source: "mobile",
          error_code: "Backend said private details",
          event_version: 1,
          client_event_id: "restored-1",
          dedupe_key: "restored-1",
          attributes: {
            sentence_index: 2,
            text: "private sentence",
            provider_error: "private provider details",
          },
          occurred_at: "2026-06-30T00:00:00.000Z",
        },
      ]),
    );
    analyticsMocks.batchEvents.mockResolvedValue({
      accepted: 2,
      deduped: 0,
      rejected: 0,
      errors: [],
    });
    const tracker = createAnalyticsTracker();
    tracker.trackEvent({
      ...eventPayload("lookup"),
      attributes: {
        response: "got_it",
        question: "private question",
        providerMessage: "private backend details",
      },
    });

    await tracker.flushNow();

    expect(analyticsMocks.batchEvents).toHaveBeenCalledWith({
      events: expect.arrayContaining([
        expect.objectContaining({
          client_event_id: "restored-1",
          error_code: "unclassified_error",
          attributes: { sentence_index: 2 },
        }),
        expect.objectContaining({
          content_id: "lookup",
          attributes: { response: "got_it" },
        }),
      ]),
    });
    tracker.dispose();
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

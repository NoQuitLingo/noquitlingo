import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiGetMock, apiPostMock } = vi.hoisted(() => ({
  apiGetMock: vi.fn(),
  apiPostMock: vi.fn(),
}));

vi.mock("../auth", () => ({
  apiGet: apiGetMock,
  apiPost: apiPostMock,
}));

import { analyticsApi } from "./analytics";

describe("analyticsApi", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("posts analytics batches to the batch endpoint", async () => {
    apiPostMock.mockResolvedValue({
      accepted: 1,
      deduped: 0,
      rejected: 0,
      errors: [],
    });

    const payload = {
      events: [
        {
          event_name: "reading_word_click",
          module: "reading",
          action: "click",
          source: "web",
          dedupe_key: "dup-1",
          occurred_at: "2026-03-09T00:00:00.000Z",
        },
      ],
    };

    await analyticsApi.batchEvents(payload);

    expect(apiPostMock).toHaveBeenCalledWith(
      "/api/analytics/events/batch",
      payload,
      { mutationNotification: "none" },
    );
  });

  it("notifies read models only for batches containing review study time", async () => {
    apiPostMock.mockResolvedValue({
      accepted: 2,
      deduped: 0,
      rejected: 0,
      errors: [],
    });
    const payload = {
      events: [
        {
          event_name: "mobile_screen_view",
          module: "navigation",
          action: "screen_view",
          source: "mobile",
          dedupe_key: "screen-1",
          occurred_at: "2026-03-09T00:00:00.000Z",
        },
        {
          event_name: "review_active_delta",
          module: "review",
          action: "active_delta",
          source: "mobile",
          dedupe_key: "review-1",
          occurred_at: "2026-03-09T00:00:01.000Z",
        },
      ],
    };

    await analyticsApi.batchEvents(payload);

    expect(apiPostMock).toHaveBeenCalledWith(
      "/api/analytics/events/batch",
      payload,
      { mutationNotification: "auto" },
    );
  });

  it("builds event query strings from provided params", async () => {
    apiGetMock.mockResolvedValue([]);

    await analyticsApi.getEvents({
      limit: 25,
      offset: 50,
      module: "podcast",
      event_name: "podcast_play_pause",
      start_at: "2026-03-01T00:00:00.000Z",
      end_at: "2026-03-09T00:00:00.000Z",
    });

    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/analytics/events?limit=25&offset=50&module=podcast&event_name=podcast_play_pause&start_at=2026-03-01T00%3A00%3A00.000Z&end_at=2026-03-09T00%3A00%3A00.000Z",
    );
  });

  it("requests basic stats with the selected day window", async () => {
    apiGetMock.mockResolvedValue({
      total_events: 0,
      module_counts: {},
      active_days: 0,
    });

    await analyticsApi.getBasicStats(30);

    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/analytics/stats/basic?days=30",
    );
  });
});

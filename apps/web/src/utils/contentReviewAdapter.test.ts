import { beforeEach, describe, expect, it, vi } from "vitest";

const { authMock } = vi.hoisted(() => ({
  authMock: {
    apiGet: vi.fn(),
    apiPost: vi.fn(),
  },
}));

vi.mock("../api/auth", async (original) => ({
  ...(await original<typeof import("../api/auth")>()),
  ...authMock,
}));
vi.mock("../../../../packages/api/src/auth", async (original) => ({
  ...(await original<typeof import("@noquitlingo/api")>()),
  ...authMock,
}));

import {
  abandonContentReviewSession,
  completeContentReviewSession,
  getPodcastContentReviewQueue,
  startContentReviewSession,
} from "./contentReviewAdapter";

describe("contentReviewAdapter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uses the sidecar content-review APIs for Cloud and Local-Only settings", async () => {
    authMock.apiGet.mockResolvedValueOnce({
      due_count: 0,
      total_count: 0,
      items: [],
    });
    authMock.apiPost
      .mockResolvedValueOnce({ review_session_id: 9 })
      .mockResolvedValueOnce({ status: "completed" })
      .mockResolvedValueOnce({ status: "abandoned" });

    const settings = { desktopRuntimeMode: "local-only" as const };
    await getPodcastContentReviewQueue(20, settings);
    await startContentReviewSession("12", settings);
    await completeContentReviewSession(
      {
        itemId: "12",
        reviewSessionId: "9",
        signalCount: 1,
        signals: [],
        resultSummary: { episode_id: "12" },
      },
      settings,
    );
    await abandonContentReviewSession(
      {
        itemId: "12",
        reviewSessionId: "9",
        resultSummary: { reason: "manual" },
      },
      settings,
    );

    expect(authMock.apiGet).toHaveBeenCalledWith(
      "/api/content-review/podcast/queue?limit=20",
    );
    expect(authMock.apiPost).toHaveBeenCalledWith(
      "/api/content-review/items/12/sessions",
      {},
    );
    expect(authMock.apiPost).toHaveBeenCalledWith(
      "/api/content-review/items/12/complete",
      {
        review_session_id: "9",
        signal_count: 1,
        signals: [],
        result_summary: { episode_id: "12" },
      },
    );
    expect(authMock.apiPost).toHaveBeenCalledWith(
      "/api/content-review/items/12/abandon",
      {
        review_session_id: "9",
        result_summary: { reason: "manual" },
      },
    );
  });

  it("maps podcast review queues to the existing backend queue endpoint", async () => {
    authMock.apiGet.mockResolvedValueOnce({
      due_count: 0,
      total_count: 0,
      items: [],
    });

    await getPodcastContentReviewQueue(5);

    expect(authMock.apiGet).toHaveBeenCalledWith(
      "/api/content-review/podcast/queue?limit=5",
    );
  });
});

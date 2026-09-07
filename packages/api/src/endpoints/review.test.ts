import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiGetMock, apiPostMock } = vi.hoisted(() => ({
  apiGetMock: vi.fn(),
  apiPostMock: vi.fn(),
}));

vi.mock("../auth", () => ({
  apiGet: apiGetMock,
  apiPost: apiPostMock,
}));

import { reviewApi } from "./review";

describe("reviewApi", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("passes the explicit enrollment reason to review create", async () => {
    apiPostMock.mockResolvedValueOnce({
      id: 9,
      due_at: "2026-08-11T00:00:00Z",
    });
    const payload = {
      source_id: "epub:book:0",
      sentence_index: 2,
      sentence_text: "Figure it out.",
      highlighted_items: ["figure out"],
      difficulty_type: "vocabulary",
      enrollment_reason: "lookup" as const,
    };

    await expect(reviewApi.create(payload)).resolves.toEqual({
      id: 9,
      due_at: "2026-08-11T00:00:00Z",
    });
    expect(apiPostMock).toHaveBeenCalledWith("/api/review/create", payload);
  });

  it("forwards cancellation to context reads", async () => {
    const controller = new AbortController();
    apiGetMock.mockResolvedValue({ target_sentence: "A sentence." });
    await reviewApi.getContext(9, { signal: controller.signal });
    expect(apiGetMock).toHaveBeenCalledWith("/api/review/context/9", {
      signal: controller.signal,
    });
  });

  it("submits semantic Sentence Review actions and corrects one transition", async () => {
    apiPostMock.mockResolvedValue({
      item_id: 9,
      transition_id: 21,
      action: "remembered",
      rating: "Good",
      answered_at: "2026-08-11T00:00:00Z",
      next_due_at: "2026-08-14T00:00:00Z",
      corrected_at: null,
    });

    await reviewApi.complete(9, "remembered");
    await reviewApi.correct(9, 21, "easy");

    expect(apiPostMock).toHaveBeenNthCalledWith(1, "/api/review/complete", {
      item_id: 9,
      action: "remembered",
    });
    expect(apiPostMock).toHaveBeenNthCalledWith(2, "/api/review/correct", {
      item_id: 9,
      transition_id: 21,
      action: "easy",
    });
  });
});

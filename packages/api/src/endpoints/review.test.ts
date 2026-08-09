import { describe, expect, it, vi } from "vitest";

const { apiPostMock } = vi.hoisted(() => ({ apiPostMock: vi.fn() }));

vi.mock("../auth", () => ({
  apiGet: vi.fn(),
  apiPost: apiPostMock,
}));

import { reviewApi } from "./review";

describe("reviewApi", () => {
  it("passes the explicit enrollment reason to review create", async () => {
    apiPostMock.mockResolvedValueOnce({ id: 9 });
    const payload = {
      source_id: "epub:book:0",
      sentence_index: 2,
      sentence_text: "Figure it out.",
      highlighted_items: ["figure out"],
      difficulty_type: "vocabulary",
      enrollment_reason: "lookup" as const,
    };

    await expect(reviewApi.create(payload)).resolves.toEqual({ id: 9 });
    expect(apiPostMock).toHaveBeenCalledWith("/api/review/create", payload);
  });
});

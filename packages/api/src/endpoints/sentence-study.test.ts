import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiGetMock, apiPostMock } = vi.hoisted(() => ({
  apiGetMock: vi.fn(),
  apiPostMock: vi.fn(),
}));

vi.mock("../auth", () => ({
  apiGet: apiGetMock,
  apiPost: apiPostMock,
}));

import { sentenceStudyApi } from "./sentence-study";

describe("sentenceStudyApi", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("surfaces batch collocation request failures so loaders can retry", async () => {
    const error = new Error("network unavailable");
    apiPostMock.mockRejectedValue(error);

    await expect(
      sentenceStudyApi.detectCollocationsBatch(["first sentence"]),
    ).rejects.toBe(error);
  });
});

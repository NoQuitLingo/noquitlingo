import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiGetMock, apiPutMock } = vi.hoisted(() => ({
  apiGetMock: vi.fn(),
  apiPutMock: vi.fn(),
}));

vi.mock("../auth", () => ({
  apiGet: apiGetMock,
  apiPut: apiPutMock,
}));

import { studyBasketApi } from "./study-basket";

describe("studyBasketApi", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("gets a study basket with encoded route parameters", async () => {
    apiGetMock.mockResolvedValue({
      source_type: "podcast",
      content_id: "episode:42",
      lookup_items: [],
      bookmarked_sentences: [],
      unclear_marks: [],
      updated_at: null,
    });

    await studyBasketApi.get("podcast", "episode:42");

    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/study-basket/podcast/episode%3A42",
      undefined,
    );
  });

  it("saves a study basket payload with encoded route parameters", async () => {
    const payload = {
      lookup_items: [],
      bookmarked_sentences: [
        {
          key: "sentence:1",
          sentence: "A saved sentence.",
          sentence_index: 1,
          source_id: "podcast:42:1",
        },
      ],
      unclear_marks: [],
    };
    apiPutMock.mockResolvedValue({
      source_type: "audiobook",
      content_id: "book 42",
      ...payload,
      updated_at: "2026-06-15T00:00:00.000Z",
    });

    await studyBasketApi.save("audiobook", "book 42", payload);

    expect(apiPutMock).toHaveBeenCalledWith(
      "/api/study-basket/audiobook/book%2042",
      payload,
    );
  });
});

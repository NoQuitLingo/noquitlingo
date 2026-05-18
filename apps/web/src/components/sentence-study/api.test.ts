import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiGetMock, apiPostMock, apiPutMock } = vi.hoisted(() => ({
  apiGetMock: vi.fn(),
  apiPostMock: vi.fn(),
  apiPutMock: vi.fn(),
}));

vi.mock("../../api/auth", () => ({
  authFetch: vi.fn(),
  apiGet: apiGetMock,
  apiPost: apiPostMock,
  apiPut: apiPutMock,
}));

import sentenceStudyApi from "./api";

describe("sentenceStudyApi content progress", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("gets shared content progress for the source", async () => {
    apiGetMock.mockResolvedValue({ anchor: null, updated_at: null });

    await sentenceStudyApi.getContentProgress("epub:book id:2");

    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/content/progress?source_type=epub&source_id=epub%3Abook%20id%3A2",
    );
  });

  it("writes current sentence anchors to shared content progress", async () => {
    apiPutMock.mockResolvedValue({});

    await sentenceStudyApi.putContentProgress("epub:book:2", 7);

    expect(apiPutMock).toHaveBeenCalledWith("/api/content/progress", {
      source_type: "epub",
      source_id: "epub:book:2",
      anchor: { kind: "sentence", index: 7 },
    });
  });

  it("posts sentence study activity deltas", async () => {
    apiPostMock.mockResolvedValue({ status: "ok" });

    await sentenceStudyApi.postContentActivity("epub:book:2", "2026-04-30", 30);

    expect(apiPostMock).toHaveBeenCalledWith("/api/content/activity", {
      source_type: "epub",
      source_id: "epub:book:2",
      mode: "sentence_study",
      local_date: "2026-04-30",
      active_seconds_delta: 30,
    });
  });

  it("requests article units through a query item id", async () => {
    apiGetMock.mockResolvedValue({ units: [] });

    await sentenceStudyApi.getArticles(
      "01_economist/te_2026.02.28/TheEconomist.2026.02.28.epub",
    );

    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/content/units/epub?item_id=01_economist%2Fte_2026.02.28%2FTheEconomist.2026.02.28.epub&include_status=true",
    );
  });
});

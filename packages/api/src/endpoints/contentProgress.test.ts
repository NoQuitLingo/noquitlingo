import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiGetMock, apiPostMock, apiPutMock } = vi.hoisted(() => ({
  apiGetMock: vi.fn(),
  apiPostMock: vi.fn(),
  apiPutMock: vi.fn(),
}));

vi.mock("../auth", () => ({
  apiGet: apiGetMock,
  apiPost: apiPostMock,
  apiPut: apiPutMock,
}));

import { contentProgressApi } from "./contentProgress";

describe("contentProgressApi", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("requests progress with encoded source parameters", async () => {
    apiGetMock.mockResolvedValue({
      source_type: "epub",
      source_id: "epub:book id:2",
      anchor: null,
      updated_at: null,
    });

    await contentProgressApi.getProgress("epub", "epub:book id:2");

    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/content/progress?source_type=epub&source_id=epub%3Abook%20id%3A2",
    );
  });

  it("puts anchor progress to the content progress endpoint", async () => {
    const payload = {
      source_type: "epub",
      source_id: "epub:book:2",
      anchor: { kind: "sentence" as const, index: 12 },
    };
    apiPutMock.mockResolvedValue({
      ...payload,
      updated_at: "2026-04-30T00:00:00Z",
    });

    await contentProgressApi.putProgress(payload);

    expect(apiPutMock).toHaveBeenCalledWith("/api/content/progress", payload);
  });

  it("posts activity deltas to the content activity endpoint", async () => {
    const payload = {
      source_type: "epub",
      source_id: "epub:book:2",
      mode: "reading" as const,
      local_date: "2026-04-30",
      active_seconds_delta: 42,
    };
    apiPostMock.mockResolvedValue({ status: "ok" });

    await contentProgressApi.postActivity(payload);

    expect(apiPostMock).toHaveBeenCalledWith("/api/content/activity", payload);
  });
});

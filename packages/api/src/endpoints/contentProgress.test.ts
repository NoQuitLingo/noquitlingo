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

  it("binds PDF progress reads to a document revision", async () => {
    const documentRevision = `sha256:${"a".repeat(64)}`;
    apiGetMock.mockResolvedValue({
      source_type: "pdf",
      source_id: "pdf:book:0",
      document_revision: documentRevision,
      anchor: null,
      updated_at: null,
    });

    await contentProgressApi.getProgress("pdf", "pdf:book:0", documentRevision);

    expect(apiGetMock).toHaveBeenCalledWith(
      `/api/content/progress?source_type=pdf&source_id=pdf%3Abook%3A0&document_revision=${encodeURIComponent(documentRevision)}`,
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

  it.each([
    {
      source_type: "epub",
      source_id: "epub:book:2",
      mode: "reading" as const,
      local_date: "2026-04-30",
      active_seconds_delta: 42,
    },
    {
      source_type: "youtube",
      source_id: "youtube",
      mode: "youtube" as const,
      local_date: "2026-07-25",
      active_seconds_delta: 60,
    },
  ])(
    "posts $mode activity deltas to the content activity endpoint",
    async (payload) => {
      apiPostMock.mockResolvedValue({ status: "ok" });

      await contentProgressApi.postActivity(payload);

      expect(apiPostMock).toHaveBeenCalledWith(
        "/api/content/activity",
        payload,
      );
    },
  );
});

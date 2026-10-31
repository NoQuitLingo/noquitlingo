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

  it("resolves an old reading anchor without issuing a write or caching the answer", async () => {
    const signal = new AbortController().signal;
    apiGetMock.mockRejectedValueOnce({ status: 409 });
    await expect(
      contentProgressApi.resolveReadingProgress(
        {
          source_type: "epub",
          source_id: "epub:book@u2:4",
          anchor: { kind: "sentence", index: 70 },
        },
        { signal },
      ),
    ).rejects.toEqual({ status: 409 });
    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/content/progress/resolve?source_type=epub&source_id=epub%3Abook%40u2%3A4&anchor_kind=sentence&anchor_index=70",
      { signal, cache: "no-store" },
    );
    expect(apiPutMock).not.toHaveBeenCalled();
    expect(apiPostMock).not.toHaveBeenCalled();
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

    expect(apiPutMock).toHaveBeenCalledWith("/api/content/progress", payload, {
      contentProgressMutation: {
        sourceType: payload.source_type,
        sourceId: payload.source_id,
        documentRevision: null,
      },
    });
  });

  it("replays original coordinates with a frozen basis and propagates conflicts", async () => {
    const request = {
      source_type: "epub" as const,
      source_id: "epub:book@u2:4",
      anchor: { kind: "sentence" as const, index: 70 },
      content_version: "a".repeat(64),
      progress_version: "b".repeat(64),
    };
    const signal = new AbortController().signal;
    apiPostMock.mockRejectedValueOnce({ status: 409 });
    await expect(
      contentProgressApi.replayReadingProgress(request, { signal }),
    ).rejects.toEqual({ status: 409 });
    expect(apiPostMock).toHaveBeenCalledWith(
      "/api/content/progress/replay",
      request,
      {
        signal,
        cache: "no-store",
        contentProgressMutation: {
          sourceType: request.source_type,
          sourceId: request.source_id,
          documentRevision: null,
        },
      },
    );
    expect(apiGetMock).not.toHaveBeenCalled();
    expect(apiPutMock).not.toHaveBeenCalled();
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
        undefined,
      );
    },
  );

  it("forwards cancellation to progress and activity writes", async () => {
    const signal = new AbortController().signal;
    const progress = {
      source_type: "epub",
      source_id: "epub:book:2",
      anchor: { kind: "sentence" as const, index: 8 },
    };
    const activity = {
      source_type: "epub",
      source_id: "epub:book:2",
      mode: "reading" as const,
      local_date: "2026-09-08",
      active_seconds_delta: 4,
    };
    await contentProgressApi.putProgress(progress, { signal });
    await contentProgressApi.postActivity(activity, { signal });
    expect(apiPutMock).toHaveBeenCalledWith("/api/content/progress", progress, {
      signal,
      contentProgressMutation: {
        sourceType: progress.source_type,
        sourceId: progress.source_id,
        documentRevision: null,
      },
    });
    expect(apiPostMock).toHaveBeenCalledWith(
      "/api/content/activity",
      activity,
      { signal },
    );
  });
});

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

import { audiobookApi } from "./audiobook";

describe("audiobookApi", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("requests audiobook progress from the audiobook-specific endpoint", async () => {
    apiGetMock.mockResolvedValue({
      book_id: "Alice Adventures",
      duration_seconds: 120,
      is_finished: false,
      last_mode: "timeline",
      position_seconds: 42,
      track_index: 0,
      updated_at: "2026-07-08T00:00:00Z",
    });

    await audiobookApi.getProgress("Alice Adventures");

    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/content/audiobook/Alice%20Adventures/progress",
      undefined,
    );
  });

  it("persists audiobook progress to the audiobook-specific endpoint", async () => {
    const payload = {
      duration_seconds: 120,
      is_finished: false,
      last_mode: "timeline",
      position_seconds: 42,
      track_index: 0,
    };
    apiPutMock.mockResolvedValue({ book_id: "Alice Adventures", ...payload });

    await audiobookApi.putProgress("Alice Adventures", payload);

    expect(apiPutMock).toHaveBeenCalledWith(
      "/api/content/audiobook/Alice%20Adventures/progress",
      payload,
    );
  });

  it("forwards cancellation to the live audiobook cursor read", async () => {
    const controller = new AbortController();
    await audiobookApi.getProgress("Alice Adventures", {
      signal: controller.signal,
    });
    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/content/audiobook/Alice%20Adventures/progress",
      { signal: controller.signal },
    );
  });

  it("keeps transcription on the audiobook transcribe endpoint", async () => {
    apiPostMock.mockResolvedValue({ status: "pending" });

    await audiobookApi.transcribe("Alice Adventures", 2, true);

    expect(apiPostMock).toHaveBeenCalledWith(
      "/api/content/audiobook/Alice%20Adventures/transcribe?track=2",
      { force: true },
    );
  });
});

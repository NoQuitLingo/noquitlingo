import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiGetMock, apiPostMock, apiPutMock } = vi.hoisted(() => ({
  apiGetMock: vi.fn(),
  apiPostMock: vi.fn(),
  apiPutMock: vi.fn(),
}));

vi.mock("../auth", () => ({
  ApiError: class ApiError extends Error {},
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
      last_mode: "timeline" as const,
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

  it("requests live managed media access without cache persistence", async () => {
    const signal = new AbortController().signal;
    apiGetMock.mockResolvedValue({
      audio_url: "/api/content/audiobook/managed-book/audio?media_token=signed",
      cover_url: null,
      expires_in: 43_200,
    });

    await expect(
      audiobookApi.getMediaAccess("managed book", 2, { signal }),
    ).resolves.toMatchObject({ expires_in: 43_200 });

    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/content/audiobook/managed%20book/media-access?track=2",
      { cache: "no-store", signal },
    );
  });

  it("resolves RSS source metadata and explicitly refreshes broken media without audio preparation", async () => {
    const signal = new AbortController().signal;
    await audiobookApi.getTrackMediaAccess("rss book", "opaque/track", {
      signal,
    });
    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/content/audiobook/books/rss%20book/chapters/opaque%2Ftrack/media-access",
      { cache: "no-store", signal },
    );
    await audiobookApi.refreshTrackMedia("rss book", "opaque/track", {
      signal,
    });
    expect(apiPostMock).toHaveBeenCalledWith(
      "/api/content/audiobook/books/rss%20book/chapters/opaque%2Ftrack/refresh-media",
      {},
      { signal },
    );
    expect("prepareTrackDownload" in audiobookApi).toBe(false);
  });

  it("keeps transcript status cancellable and separate from media transfer", async () => {
    const signal = new AbortController().signal;
    await audiobookApi.getTrackTranscript("book", "track", { signal });
    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/content/audiobook/books/book/chapters/track/transcription",
      { cache: "no-store", signal },
    );
    expect(apiPostMock).not.toHaveBeenCalled();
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

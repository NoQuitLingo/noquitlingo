import { beforeEach, describe, expect, it, vi } from "vitest";

const { authMock } = vi.hoisted(() => ({
  authMock: {
    apiGet: vi.fn(),
    apiPost: vi.fn(),
    apiPut: vi.fn(),
  },
}));

vi.mock("../api/auth", () => authMock);

import {
  contentProgressAdapter,
  createContentProgressApiClient,
} from "./contentProgressAdapter";

describe("contentProgressAdapter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uses the sidecar content progress API for reads and mutations", async () => {
    authMock.apiGet.mockResolvedValueOnce({
      source_type: "epub",
      source_id: "book-1",
      anchor: null,
      updated_at: null,
    });
    authMock.apiPut.mockResolvedValueOnce({
      source_type: "epub",
      source_id: "book-1",
      anchor: { kind: "sentence", index: 3 },
      updated_at: "2026-07-02T00:00:00.000Z",
    });
    authMock.apiPost.mockResolvedValueOnce({ status: "ok" });

    await contentProgressAdapter.getProgress("epub", "book-1", {
      desktopRuntimeMode: "local-only",
    });
    await contentProgressAdapter.putProgress(
      {
        source_type: "epub",
        source_id: "book-1",
        anchor: { kind: "sentence", index: 3 },
      },
      { desktopRuntimeMode: "local-only" },
    );
    await contentProgressAdapter.postActivity(
      {
        source_type: "epub",
        source_id: "book-1",
        mode: "reading",
        local_date: "2026-07-02",
        active_seconds_delta: 30,
      },
      { desktopRuntimeMode: "local-only" },
    );

    expect(authMock.apiGet).toHaveBeenCalledWith(
      "/api/content/progress?source_type=epub&source_id=book-1",
    );
    expect(authMock.apiPut).toHaveBeenCalledWith("/api/content/progress", {
      source_type: "epub",
      source_id: "book-1",
      anchor: { kind: "sentence", index: 3 },
    });
    expect(authMock.apiPost).toHaveBeenCalledWith("/api/content/activity", {
      source_type: "epub",
      source_id: "book-1",
      mode: "reading",
      local_date: "2026-07-02",
      active_seconds_delta: 30,
    });
  });

  it("intercepts only content progress calls in ReadingTracker-style clients", async () => {
    authMock.apiPut.mockResolvedValueOnce({
      source_type: "epub",
      source_id: "book-1",
      anchor: { kind: "sentence", index: 8 },
      updated_at: "2026-07-02T00:00:00.000Z",
    });
    authMock.apiPost.mockResolvedValueOnce({ status: "ok" });
    const fallback = {
      put: vi.fn().mockResolvedValue({ fallback: true }),
      post: vi.fn().mockResolvedValue({ fallback: true }),
    };
    const client = createContentProgressApiClient(fallback, {
      desktopRuntimeMode: "local-only",
    });

    await client.put("/api/content/progress", {
      source_type: "epub",
      source_id: "book-1",
      anchor: { kind: "sentence", index: 8 },
    });
    await client.post("/api/content/activity", {
      source_type: "epub",
      source_id: "book-1",
      mode: "reading",
      local_date: "2026-07-02",
      active_seconds_delta: 5,
    });
    await client.put("/api/proficiency/word", { word: "test" });

    expect(fallback.put).toHaveBeenCalledTimes(1);
    expect(fallback.put).toHaveBeenCalledWith("/api/proficiency/word", {
      word: "test",
    });
    expect(authMock.apiPut).toHaveBeenCalledWith("/api/content/progress", {
      source_type: "epub",
      source_id: "book-1",
      anchor: { kind: "sentence", index: 8 },
    });
    expect(authMock.apiPost).toHaveBeenCalledWith("/api/content/activity", {
      source_type: "epub",
      source_id: "book-1",
      mode: "reading",
      local_date: "2026-07-02",
      active_seconds_delta: 5,
    });
  });
});

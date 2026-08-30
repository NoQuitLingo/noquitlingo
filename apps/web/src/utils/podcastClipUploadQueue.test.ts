import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PodcastReviewClipResponse } from "@lumoralingo/api";

const mocks = vi.hoisted(() => ({
  cut: vi.fn(),
  hash: vi.fn(),
  records: new Map<string, unknown>(),
  upload: vi.fn(),
}));

vi.mock("idb-keyval", () => ({
  createStore: vi.fn(() => ({})),
  del: vi.fn(async (key: string) => {
    mocks.records.delete(key);
  }),
  entries: vi.fn(async () => [...mocks.records.entries()]),
  set: vi.fn(async (key: string, value: unknown) => {
    mocks.records.set(key, value);
  }),
}));

vi.mock("@lumoralingo/api", () => ({
  podcastReviewApi: {
    uploadClipAsset: mocks.upload,
  },
}));

vi.mock("./podcastOfflineScope", () => ({
  buildScopedStorageKey: (key: string) => `test-account:${key}`,
}));

vi.mock("./podcastClipAudio", () => ({
  cutPodcastClip: mocks.cut,
  PODCAST_CLIP_UPLOAD_EXTENSION: "webm",
  sha256PodcastClip: mocks.hash,
}));

import {
  listPendingPodcastClipUploads,
  materializePodcastClipUploads,
} from "./podcastClipUploadQueue";

const clip: PodcastReviewClipResponse = {
  id: 7,
  episode_id: 42,
  candidate_key: "candidate-7",
  title: "Downloaded Episode",
  start_seconds: 10,
  end_seconds: 18,
  duration_seconds: 8,
  transcript: "A useful sentence.",
  reasons: ["unclear"],
  is_manual: false,
  status: "awaiting_upload" as const,
};

describe("podcastClipUploadQueue", () => {
  beforeEach(() => {
    mocks.records.clear();
    mocks.cut.mockReset().mockResolvedValue(new Blob(["clip"]));
    mocks.hash.mockReset().mockResolvedValue("a".repeat(64));
    mocks.upload.mockReset();
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value: true,
    });
  });

  it("reuses a prepared offline Clip when a confirmed Plan is reopened", async () => {
    mocks.upload
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(undefined);

    const first = await materializePodcastClipUploads({
      audioUrl: "blob:downloaded-episode",
      clips: [clip],
    });

    expect(first).toEqual({ created: 1, pending: 1, uploaded: 0 });
    expect(mocks.cut).toHaveBeenCalledOnce();
    expect(await listPendingPodcastClipUploads()).toHaveLength(1);

    const recovered = await materializePodcastClipUploads({
      audioUrl: "blob:downloaded-episode",
      clips: [clip],
    });

    expect(recovered).toEqual({ created: 0, pending: 0, uploaded: 1 });
    expect(mocks.cut).toHaveBeenCalledOnce();
    expect(mocks.upload).toHaveBeenCalledTimes(2);
    expect(await listPendingPodcastClipUploads()).toHaveLength(0);
  });
});

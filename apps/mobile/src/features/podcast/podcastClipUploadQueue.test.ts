import type { PodcastClipPlanConfirmResponse } from "@lumoralingo/api";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  exportClip: vi.fn(),
  files: new Set<string>(),
  storage: new Map<string, string>(),
  upload: vi.fn(),
}));

vi.mock("../../lib/mmkvStorage", () => ({
  mobileStorage: {
    getItem: (key: string) => mocks.storage.get(key) ?? null,
    removeItem: (key: string) => mocks.storage.delete(key),
    setItem: (key: string, value: string) => mocks.storage.set(key, value),
  },
}));

vi.mock("expo-file-system", () => ({
  File: class MockFile {
    constructor(readonly uri: string) {}

    get exists() {
      return mocks.files.has(this.uri);
    }

    delete() {
      mocks.files.delete(this.uri);
    }
  },
}));

vi.mock("@lumoralingo/api", () => ({
  podcastReviewApi: {
    uploadClipAsset: mocks.upload,
  },
}));

vi.mock("./media3Audio", () => ({
  exportDownloadedPodcastClip: mocks.exportClip,
}));

import {
  getPendingPodcastClipUploadCount,
  materializePodcastClipUploads,
} from "./podcastClipUploadQueue";

function result(): PodcastClipPlanConfirmResponse {
  return {
    plan: {
      id: 1,
      episode_id: 7,
      session_key: "podcast-episode:7",
      batch_number: 1,
      revision: 1,
      status: "confirmed",
      coverage: 1,
      coverage_label: "Balanced",
      candidate_count: 2,
      selected_count: 2,
      manual_count: 1,
      estimated_minutes: 1,
      algorithm_version: "test-v1",
      candidates: [],
      created_at: "2026-08-29T00:00:00Z",
      confirmed_at: "2026-08-29T00:01:00Z",
    },
    clips: [
      {
        id: 41,
        episode_id: 7,
        candidate_key: "candidate:pending",
        title: "Episode",
        source_title: "Show",
        start_seconds: 10,
        end_seconds: 18,
        duration_seconds: 8,
        transcript: "Pending Clip",
        previous_context: null,
        next_context: null,
        reasons: ["manual_clip"],
        is_manual: true,
        status: "awaiting_upload",
        upload_error: null,
        asset_id: null,
        asset_sha256: null,
        source_sha256: null,
        asset_url: null,
      },
      {
        id: 42,
        episode_id: 7,
        candidate_key: "candidate:ready",
        title: "Episode",
        source_title: "Show",
        start_seconds: 30,
        end_seconds: 38,
        duration_seconds: 8,
        transcript: "Ready Clip",
        previous_context: null,
        next_context: null,
        reasons: ["lookup"],
        is_manual: false,
        status: "ready_new",
        upload_error: null,
        asset_id: 9,
        asset_sha256: "a".repeat(64),
        source_sha256: "b".repeat(64),
        asset_url: "/api/podcast-review/assets/9",
      },
    ],
  };
}

describe("podcastClipUploadQueue", () => {
  beforeEach(() => {
    mocks.exportClip.mockReset();
    mocks.files.clear();
    mocks.storage.clear();
    mocks.upload.mockReset();
    mocks.exportClip.mockImplementation(
      async ({ clipId }: { clipId: number }) => {
        const uri = `file:///clips/${clipId}.m4a`;
        mocks.files.add(uri);
        return {
          byteSize: 1024,
          fileName: `${clipId}.m4a`,
          mimeType: "audio/mp4",
          reused: false,
          sourceSha256: "c".repeat(64),
          uri,
        };
      },
    );
  });

  it("persists an exported Clip after upload failure and resumes without recutting", async () => {
    mocks.upload.mockRejectedValueOnce(new Error("offline"));

    const first = await materializePodcastClipUploads({
      result: result(),
      scopeKey: "account-a",
      sourceUri: "file:///downloads/episode.mp3",
    });

    expect(first).toEqual({ created: 1, pending: 1, uploaded: 0 });
    expect(getPendingPodcastClipUploadCount("account-a")).toBe(1);
    expect(mocks.exportClip).toHaveBeenCalledTimes(1);

    mocks.upload.mockResolvedValueOnce({});
    const retry = await materializePodcastClipUploads({
      result: result(),
      scopeKey: "account-a",
      sourceUri: "file:///downloads/episode.mp3",
    });

    expect(retry).toEqual({ created: 0, pending: 0, uploaded: 1 });
    expect(getPendingPodcastClipUploadCount("account-a")).toBe(0);
    expect(mocks.exportClip).toHaveBeenCalledTimes(1);
    expect(mocks.files.size).toBe(0);
  });
});

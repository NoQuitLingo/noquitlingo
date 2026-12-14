import type { PodcastReviewClipResponse } from "@lumoralingo/api";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createCutter: vi.fn(),
  cut: vi.fn(),
  cutterDispose: vi.fn(),
  hash: vi.fn(),
  maxRecordCount: 0,
  operationOrder: [] as string[],
  records: new Map<string, unknown>(),
  scope: "test-account",
  upload: vi.fn(),
  createRecent: vi.fn(),
}));

vi.mock("idb-keyval", () => ({
  createStore: vi.fn(() => ({})),
  del: vi.fn(async (key: string) => {
    mocks.records.delete(key);
  }),
  entries: vi.fn(async () => [...mocks.records.entries()]),
  get: vi.fn(async (key: string) => mocks.records.get(key)),
  set: vi.fn(async (key: string, value: unknown) => {
    mocks.records.set(key, value);
    mocks.maxRecordCount = Math.max(mocks.maxRecordCount, mocks.records.size);
  }),
}));

vi.mock("@lumoralingo/api", () => {
  class ApiError extends Error {
    readonly status: number;

    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  }

  return {
    ApiError,
    AuthRuntimeChangedError: class extends Error {},
    authService: {
      captureRuntimeGuard: () => {
        const scope = mocks.scope;
        return () => scope === mocks.scope;
      },
    },
    podcastReviewApi: {
      createRecentClip: mocks.createRecent,
      uploadClipAsset: mocks.upload,
    },
  };
});

vi.mock("./podcastOfflineScope", () => ({
  buildScopedStorageKey: (key: string) => `${mocks.scope}:${key}`,
}));

vi.mock("./podcastClipAudio", () => {
  class PodcastClipAudioError extends Error {
    readonly code: string;

    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  }

  return {
    createPodcastClipCutter: mocks.createCutter,
    PodcastClipAudioError,
    PODCAST_CLIP_UPLOAD_EXTENSION: "m4a",
    sha256PodcastClip: mocks.hash,
  };
});

import { ApiError } from "@lumoralingo/api";
import { PodcastClipAudioError } from "./podcastClipAudio";
import {
  flushPendingPodcastClipUploads,
  listPendingPodcastClipUploads,
  materializePodcastClipUploads,
  saveRecentPodcastClip,
  type PendingPodcastClipUpload,
  type PodcastClipUploadProgress,
} from "./podcastClipUploadQueue";

function makeClip(id: number, startSeconds: number): PodcastReviewClipResponse {
  return {
    id,
    learning_language: "en",
    episode_id: 42,
    candidate_key: `candidate-${id}`,
    title: "Downloaded Episode",
    start_seconds: startSeconds,
    end_seconds: startSeconds + 8,
    duration_seconds: 8,
    transcript: `A useful sentence ${id}.`,
    reasons: ["unclear"],
    is_manual: false,
    status: "awaiting_upload" as const,
  };
}

function pendingRecord(
  clipId: number,
  createdAt: string,
): PendingPodcastClipUpload {
  return {
    key: `test-account:podcast-clip-upload:${clipId}`,
    clipId,
    episodeId: 42,
    candidateKey: `candidate-${clipId}`,
    sourceSha256: "a".repeat(64),
    audio: new Blob([`clip-${clipId}`], { type: "audio/mp4" }),
    createdAt,
    attemptCount: 0,
    lastError: null,
  };
}

describe("podcastClipUploadQueue", () => {
  beforeEach(() => {
    mocks.records.clear();
    mocks.createRecent.mockReset();
    mocks.maxRecordCount = 0;
    mocks.operationOrder.length = 0;
    mocks.scope = "test-account";
    mocks.cut.mockReset().mockImplementation(async ({ startSeconds }) => {
      mocks.operationOrder.push(`cut:${startSeconds}`);
      return new Blob([`clip-${startSeconds}`], { type: "audio/mp4" });
    });
    mocks.cutterDispose.mockReset();
    mocks.createCutter.mockReset().mockResolvedValue({
      cut: mocks.cut,
      dispose: mocks.cutterDispose,
    });
    mocks.hash.mockReset().mockResolvedValue("a".repeat(64));
    mocks.upload.mockReset().mockImplementation(async (clipId: number) => {
      mocks.operationOrder.push(`upload:${clipId}`);
    });
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value: true,
    });
  });

  it("persists the WAV before creating a Clip and recovers both phases without a source cutter", async () => {
    const request = {
      capture_id: "recent-1",
      content_language: "en-US",
      learning_language: "en" as const,
      start_seconds: 20,
      end_seconds: 35,
      transcript: "Frozen text",
      source_sha256: "c".repeat(64),
    };
    const wav = new Uint8Array([82, 73, 70, 70, 1, 2]);
    mocks.createRecent.mockImplementationOnce(async () => {
      const record = [...mocks.records.values()][0] as PendingPodcastClipUpload;
      expect(record.recentRequest).toEqual(request);
      expect(record.audio.type).toBe("audio/wav");
      expect(record.audio.size).toBe(wav.length);
      throw new Error("offline");
    });
    expect(
      await saveRecentPodcastClip({ episodeId: 42, request, wav }),
    ).toEqual({ status: "pending" });
    mocks.createRecent.mockResolvedValueOnce({ id: 99 });
    mocks.upload.mockRejectedValueOnce(new Error("interrupted"));
    await flushPendingPodcastClipUploads();
    expect((await listPendingPodcastClipUploads())[0].clipId).toBe(99);
    await flushPendingPodcastClipUploads();
    expect(mocks.createRecent).toHaveBeenCalledTimes(2);
    expect(mocks.upload).toHaveBeenLastCalledWith(
      99,
      expect.any(Blob),
      request.source_sha256,
      "podcast-clip-99.wav",
    );
    expect(mocks.records.size).toBe(0);
    expect(mocks.createCutter).not.toHaveBeenCalled();
  });

  it("recovers the one prepared Clip before encoding anything again", async () => {
    mocks.upload
      .mockRejectedValueOnce(new Error("offline"))
      .mockImplementationOnce(async (clipId: number) => {
        mocks.operationOrder.push(`upload:${clipId}`);
      });
    const clip = makeClip(7, 10);

    const first = await materializePodcastClipUploads({
      audioUrl: "blob:downloaded-episode",
      clips: [clip],
    });

    expect(first).toMatchObject({
      created: 1,
      encoded: 1,
      failed: 0,
      paused: true,
      pauseReason: "network",
      pending: 1,
      total: 1,
      uploaded: 0,
    });
    expect(mocks.cut).toHaveBeenCalledOnce();
    expect(await listPendingPodcastClipUploads()).toHaveLength(1);

    const recovered = await materializePodcastClipUploads({
      audioUrl: "blob:downloaded-episode",
      clips: [clip],
    });

    expect(recovered).toMatchObject({
      created: 0,
      encoded: 0,
      failed: 0,
      paused: false,
      pending: 0,
      total: 1,
      uploaded: 1,
    });
    expect(mocks.cut).toHaveBeenCalledOnce();
    expect(mocks.upload).toHaveBeenCalledTimes(2);
    expect(await listPendingPodcastClipUploads()).toHaveLength(0);
  });

  it("encodes, persists, uploads, and deletes one Clip before starting the next", async () => {
    const progress: PodcastClipUploadProgress[] = [];

    const result = await materializePodcastClipUploads({
      audioUrl: "blob:downloaded-episode",
      clips: [makeClip(3, 30), makeClip(1, 10), makeClip(2, 20)],
      onProgress: (value) => progress.push(value),
    });

    expect(result).toMatchObject({
      created: 3,
      encoded: 3,
      failed: 0,
      paused: false,
      pending: 0,
      total: 3,
      uploaded: 3,
    });
    expect(mocks.operationOrder).toEqual([
      "cut:10",
      "upload:1",
      "cut:20",
      "upload:2",
      "cut:30",
      "upload:3",
    ]);
    expect(mocks.createCutter).toHaveBeenCalledOnce();
    expect(mocks.cutterDispose).toHaveBeenCalledOnce();
    expect(mocks.maxRecordCount).toBe(1);
    expect(progress.at(-1)).toMatchObject({
      encoded: 3,
      failed: 0,
      phase: "complete",
      pending: 0,
      uploaded: 3,
    });
  });

  it("deletes a deterministic bad upload and continues with later Clips", async () => {
    let uploadCount = 0;
    mocks.upload.mockImplementation(async (clipId: number) => {
      mocks.operationOrder.push(`upload:${clipId}`);
      uploadCount += 1;
      if (uploadCount === 1) throw new ApiError(422, "invalid media");
    });

    const result = await materializePodcastClipUploads({
      audioUrl: "blob:downloaded-episode",
      clips: [makeClip(1, 10), makeClip(2, 20)],
    });

    expect(result).toMatchObject({
      created: 2,
      encoded: 2,
      failed: 1,
      paused: false,
      pending: 0,
      uploaded: 1,
    });
    expect(mocks.operationOrder).toEqual([
      "cut:10",
      "upload:1",
      "cut:20",
      "upload:2",
    ]);
    expect(await listPendingPodcastClipUploads()).toHaveLength(0);
  });

  it("keeps only the current Blob and stops encoding after a network failure", async () => {
    mocks.upload.mockImplementation(async (clipId: number) => {
      mocks.operationOrder.push(`upload:${clipId}`);
      throw new Error("connection reset");
    });

    const result = await materializePodcastClipUploads({
      audioUrl: "blob:downloaded-episode",
      clips: [makeClip(1, 10), makeClip(2, 20)],
    });

    expect(result).toMatchObject({
      created: 1,
      encoded: 1,
      failed: 0,
      paused: true,
      pauseReason: "network",
      pending: 1,
      uploaded: 0,
    });
    expect(mocks.operationOrder).toEqual(["cut:10", "upload:1"]);
    expect(mocks.maxRecordCount).toBe(1);
  });

  it("continues after one local Clip encoding failure", async () => {
    mocks.cut.mockImplementation(async ({ startSeconds }) => {
      mocks.operationOrder.push(`cut:${startSeconds}`);
      if (startSeconds === 10) {
        throw new PodcastClipAudioError(
          "clip_encode_failed",
          "one Clip failed",
        );
      }
      return new Blob(["clip"], { type: "audio/mp4" });
    });

    const result = await materializePodcastClipUploads({
      audioUrl: "blob:downloaded-episode",
      clips: [makeClip(1, 10), makeClip(2, 20)],
    });

    expect(result).toMatchObject({
      created: 1,
      encoded: 1,
      failed: 1,
      paused: false,
      pending: 0,
      uploaded: 1,
    });
    expect(mocks.operationOrder).toEqual(["cut:10", "cut:20", "upload:2"]);
  });

  it("pauses the batch when the bundled encoder cannot start", async () => {
    mocks.cut.mockImplementation(async ({ startSeconds }) => {
      mocks.operationOrder.push(`cut:${startSeconds}`);
      throw new PodcastClipAudioError(
        "encoder_init_failed",
        "AAC Worker failed",
      );
    });

    const result = await materializePodcastClipUploads({
      audioUrl: "blob:downloaded-episode",
      clips: [makeClip(1, 10), makeClip(2, 20)],
    });

    expect(result).toMatchObject({
      created: 0,
      encoded: 0,
      failed: 0,
      paused: true,
      pauseReason: "encoder_init_failed",
      pending: 0,
      uploaded: 0,
    });
    expect(mocks.operationOrder).toEqual(["cut:10"]);
  });

  it("does not encode more Clips while offline", async () => {
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value: false,
    });

    const result = await materializePodcastClipUploads({
      audioUrl: "blob:downloaded-episode",
      clips: [makeClip(1, 10), makeClip(2, 20)],
    });

    expect(result).toMatchObject({
      created: 0,
      paused: true,
      pauseReason: "offline",
      pending: 0,
    });
    expect(mocks.cut).not.toHaveBeenCalled();
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it("stops a Review Hub retry after the first systemic upload error", async () => {
    const first = pendingRecord(1, "2026-01-01T00:00:00Z");
    const second = pendingRecord(2, "2026-01-01T00:00:01Z");
    mocks.records.set(first.key, first);
    mocks.records.set(second.key, second);
    mocks.upload.mockImplementation(async (clipId: number) => {
      mocks.operationOrder.push(`upload:${clipId}`);
      throw new ApiError(503, "backend unavailable");
    });

    const result = await flushPendingPodcastClipUploads();

    expect(result).toMatchObject({
      failed: 0,
      paused: true,
      pauseReason: "server",
      pending: 2,
      uploaded: 0,
    });
    expect(mocks.operationOrder).toEqual(["upload:1"]);
  });
});

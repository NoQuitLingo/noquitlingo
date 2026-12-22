import type { PodcastClipPlanConfirmResponse } from "@noquitlingo/api";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  exportClip: vi.fn(),
  files: new Set<string>(),
  storage: new Map<string, string>(),
  upload: vi.fn(),
  createRecent: vi.fn(),
  scope: "account-a",
  epoch: 0,
  bytes: new Map<string, Uint8Array>(),
}));

vi.mock("../../lib/mmkvStorage", () => ({
  mobileStorage: {
    getItem: (key: string) => mocks.storage.get(key) ?? null,
    removeItem: (key: string) => mocks.storage.delete(key),
    setItem: (key: string, value: string) => mocks.storage.set(key, value),
  },
}));

vi.mock("../../lib/persistenceScope", () => ({
  getActiveMobilePersistenceScope: async () => ({ scopeId: mocks.scope }),
}));
vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA256" },
  digestStringAsync: async (_algorithm: string, value: string) => value,
}));
vi.mock("expo-file-system", () => ({
  Paths: { document: "file:///documents" },
  Directory: class {
    uri: string;
    constructor(...parts: string[]) {
      this.uri = parts.join("/");
    }
    create() {}
  },
  File: class MockFile {
    uri: string;
    constructor(root: string | { uri: string }, name?: string) {
      this.uri =
        (typeof root === "string" ? root : root.uri) + (name ? `/${name}` : "");
    }
    create() {
      mocks.files.add(this.uri);
    }
    write(bytes: Uint8Array) {
      mocks.bytes.set(this.uri, bytes.slice());
    }

    get exists() {
      return mocks.files.has(this.uri);
    }

    delete() {
      mocks.files.delete(this.uri);
    }
  },
}));

vi.mock("@noquitlingo/api", () => ({
  AuthRuntimeChangedError: class extends Error {},
  authService: {
    captureRuntimeGuard: () => {
      const epoch = mocks.epoch;
      return () => epoch === mocks.epoch;
    },
    getSessionScope: () => mocks.scope,
  },
  podcastReviewApi: {
    uploadClipAsset: mocks.upload,
    createRecentClip: mocks.createRecent,
  },
}));

vi.mock("./media3Audio", () => ({
  exportDownloadedPodcastClip: mocks.exportClip,
}));

import {
  getPendingPodcastClipUploadCount,
  materializePodcastClipUploads,
  saveRecentPodcastClip,
  flushPendingPodcastClipUploads,
} from "./podcastClipUploadQueue";

function result(): PodcastClipPlanConfirmResponse {
  return {
    plan: {
      id: 1,
      learning_language: "en",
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
        learning_language: "en",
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
        learning_language: "en",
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
    mocks.createRecent.mockReset();
    mocks.scope = "account-a";
    mocks.epoch++;
    mocks.bytes.clear();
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

  it("persists prepared bytes and creation identity before HTTP, then retries without recapturing", async () => {
    const request = {
      capture_id: "frozen-one",
      content_language: "en-US",
      learning_language: "en" as const,
      start_seconds: 10,
      end_seconds: 25,
      transcript: "Frozen text",
      source_sha256: "d".repeat(64),
    };
    const wav = new Uint8Array([82, 73, 70, 70, 1, 2, 3]);
    mocks.createRecent.mockImplementationOnce(async () => {
      const queued = JSON.parse([...mocks.storage.values()][0]);
      expect(queued[0].recent.request).toEqual(request);
      expect(mocks.bytes.get(queued[0].outputUri)).toEqual(wav);
      throw new Error("offline");
    });
    expect(await saveRecentPodcastClip({ episodeId: 7, request, wav })).toEqual(
      { status: "pending" },
    );
    mocks.createRecent.mockResolvedValueOnce({ id: 71 });
    mocks.upload.mockRejectedValueOnce(new Error("interrupted"));
    await flushPendingPodcastClipUploads("account-a");
    expect(getPendingPodcastClipUploadCount("account-a")).toBe(1);
    mocks.upload.mockResolvedValueOnce({});
    await flushPendingPodcastClipUploads("account-a");
    expect(mocks.createRecent).toHaveBeenCalledTimes(2);
    expect(mocks.exportClip).not.toHaveBeenCalled();
    expect(mocks.upload).toHaveBeenLastCalledWith(
      71,
      expect.anything(),
      request.source_sha256,
      "frozen-one.wav",
    );
    expect(getPendingPodcastClipUploadCount("account-a")).toBe(0);
    expect(mocks.files.size).toBe(0);
  });

  it("holds an unscoped create and its WAV across flushes without blocking uploads", async () => {
    const key = "podcast-clip-upload-outbox:v1:account-a";
    const request = {
      capture_id: "legacy",
      start_seconds: 0,
      end_seconds: 15,
      transcript: "Original text",
      source_sha256: "a".repeat(64),
    };
    const legacy = {
      recent: { episodeId: 7, request },
      createdAt: "2026-08-29T00:00:00Z",
      sourceUri: "",
      outputUri: "file:///documents/legacy.wav",
      sourceSha256: request.source_sha256,
      startSeconds: 0,
      endSeconds: 15,
    };
    const created = {
      ...legacy,
      recent: { episodeId: 7, request: { ...request, capture_id: "created" } },
      outputUri: "file:///documents/created.wav",
      clipId: 70,
    };
    mocks.storage.set(key, JSON.stringify([legacy, created]));
    mocks.files.add(legacy.outputUri);
    mocks.files.add(created.outputUri);
    mocks.createRecent.mockResolvedValue({ id: 71 });
    mocks.upload.mockResolvedValue({});
    const current = {
      ...request,
      capture_id: "current",
      content_language: "und",
      learning_language: "en" as const,
    };
    expect(
      await saveRecentPodcastClip({
        episodeId: 7,
        request: current,
        wav: new Uint8Array([1]),
      }),
    ).toEqual({ status: "saved" });
    expect(await flushPendingPodcastClipUploads("account-a")).toEqual({
      created: 0,
      pending: 0,
      uploaded: 0,
    });
    expect(mocks.createRecent).toHaveBeenCalledExactlyOnceWith(7, current);
    expect(mocks.upload.mock.calls.map(([id]) => id)).toEqual([70, 71]);
    expect(JSON.parse(mocks.storage.get(key)!)).toEqual([legacy]);
    expect([...mocks.files]).toEqual([legacy.outputUri]);
  });

  it("does not upload a persisted capture with another account", async () => {
    const request = {
      capture_id: "scope-test",
      content_language: "en-US",
      learning_language: "en" as const,
      start_seconds: 0,
      end_seconds: 15,
      transcript: "Text",
      source_sha256: "a".repeat(64),
    };
    mocks.createRecent.mockRejectedValueOnce(new Error("offline"));
    await saveRecentPodcastClip({
      episodeId: 7,
      request,
      wav: new Uint8Array([1, 2]),
    });
    mocks.scope = "account-b";
    mocks.epoch++;
    await flushPendingPodcastClipUploads("account-a");
    expect(mocks.createRecent).toHaveBeenCalledTimes(1);
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(getPendingPodcastClipUploadCount("account-a")).toBe(1);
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

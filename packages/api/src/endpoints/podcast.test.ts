import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  apiDeleteMock,
  apiGetMock,
  apiPatchMock,
  apiPostMock,
  authFetchMock,
  captureRuntimeGuardMock,
} = vi.hoisted(() => ({
  apiDeleteMock: vi.fn(),
  apiGetMock: vi.fn(),
  apiPatchMock: vi.fn(),
  apiPostMock: vi.fn(),
  authFetchMock: vi.fn(),
  captureRuntimeGuardMock: vi.fn(),
}));

vi.mock("../auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../auth")>()),
  authService: { captureRuntimeGuard: captureRuntimeGuardMock },
  apiDelete: apiDeleteMock,
  apiGet: apiGetMock,
  apiPatch: apiPatchMock,
  apiPost: apiPostMock,
  authFetch: authFetchMock,
}));

import { ApiError } from "../auth";
import {
  bindPodcastRecordIngestion,
  buildPodcastEpisodeArtworkPath,
  buildPodcastFeedArtworkPath,
  podcastApi,
  type PodcastArtworkVariant,
} from "./podcast";

describe("buildPodcastFeedArtworkPath", () => {
  it("builds relative feed artwork paths for supported variants", () => {
    expect(buildPodcastFeedArtworkPath(42)).toBe(
      "/api/podcast/feed/42/artwork?variant=thumb",
    );
    expect(buildPodcastFeedArtworkPath(42, "large")).toBe(
      "/api/podcast/feed/42/artwork?variant=large",
    );
    expect(buildPodcastFeedArtworkPath(42)).not.toMatch(/^https?:\/\//);
  });

  it.each([
    0,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
    "42" as unknown as number,
  ])("rejects invalid feed id %s", (feedId) => {
    expect(() => buildPodcastFeedArtworkPath(feedId)).toThrow(RangeError);
  });

  it("rejects unsupported artwork variants at runtime", () => {
    expect(() =>
      buildPodcastFeedArtworkPath(42, "original" as PodcastArtworkVariant),
    ).toThrow(RangeError);
  });
});

describe("buildPodcastEpisodeArtworkPath", () => {
  it("builds relative episode artwork paths for supported variants", () => {
    expect(buildPodcastEpisodeArtworkPath(42)).toBe(
      "/api/podcast/episode/42/artwork?variant=thumb",
    );
    expect(buildPodcastEpisodeArtworkPath(42, "large")).toBe(
      "/api/podcast/episode/42/artwork?variant=large",
    );
    expect(buildPodcastEpisodeArtworkPath(42)).not.toMatch(/^https?:\/\//);
  });

  it("rejects invalid episode ids and unsupported variants", () => {
    expect(() => buildPodcastEpisodeArtworkPath(0)).toThrow(RangeError);
    expect(() =>
      buildPodcastEpisodeArtworkPath(42, "original" as PodcastArtworkVariant),
    ).toThrow(RangeError);
  });
});

describe("podcastApi", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    captureRuntimeGuardMock.mockReturnValue(() => true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("attaches the podcast channel name to episodes loaded from a feed", async () => {
    apiGetMock.mockResolvedValue({
      feed: {
        id: 7,
        title: "Acquired",
        rss_url: "https://example.com/acquired.xml",
      },
      episodes: [
        {
          id: 42,
          guid: "episode-42",
          title: "The Stubborn Genius of James Dyson",
          audio_url: "https://cdn.example.com/audio.mp3",
          transcript_status: "none",
          position_seconds: 0,
          is_finished: false,
        },
      ],
      is_subscribed: true,
      total_episodes: 1,
    });

    const detail = await podcastApi.getFeed(7);

    expect(detail.episodes[0]?.feed_title).toBe("Acquired");
  });

  it("forwards AbortSignal cancellation to player content requests", async () => {
    const controller = new AbortController();
    const abortError = new Error("aborted");
    abortError.name = "AbortError";
    apiGetMock.mockImplementationOnce(
      (_path: string, options?: RequestInit) =>
        new Promise<never>((_, reject) => {
          options?.signal?.addEventListener("abort", () => reject(abortError), {
            once: true,
          });
        }),
    );

    const request = podcastApi.getPlayerContent(42, {
      signal: controller.signal,
    });
    controller.abort();

    await expect(request).rejects.toBe(abortError);
    expect(apiGetMock).toHaveBeenCalledWith("/api/content/player/podcast/42", {
      signal: controller.signal,
    });
  });

  it("uses the feed image as the episode image fallback", async () => {
    apiPostMock.mockResolvedValue([
      {
        episode: {
          id: 42,
          guid: "episode-42",
          title: "A demo episode",
          audio_url: "https://cdn.example.com/audio.mp3",
          transcript_status: "none",
          position_seconds: 0,
          is_finished: false,
        },
        feed: {
          id: 7,
          title: "Demo Feed",
          image_url: "https://cdn.example.com/feed-cover.jpg",
        },
      },
    ]);

    const episode = await podcastApi.getEpisode(42);

    expect(episode.image_url).toBe("https://cdn.example.com/feed-cover.jpg");
  });

  it("attaches the podcast channel name to an episode loaded by id", async () => {
    apiPostMock.mockResolvedValue([
      {
        episode: {
          id: 42,
          guid: "episode-42",
          title: "A demo episode",
          audio_url: "https://cdn.example.com/audio.mp3",
          transcript_status: "none",
          position_seconds: 0,
          is_finished: false,
        },
        feed: {
          id: 7,
          title: "Acquired",
        },
      },
    ]);

    const episode = await podcastApi.getEpisode(42);

    expect(episode.feed_title).toBe("Acquired");
  });

  it("attaches each podcast channel name to episodes loaded in a batch", async () => {
    apiPostMock.mockResolvedValue([
      {
        episode: {
          id: 42,
          guid: "episode-42",
          title: "A demo episode",
          audio_url: "https://cdn.example.com/audio.mp3",
          transcript_status: "none",
          position_seconds: 0,
          is_finished: false,
        },
        feed: {
          id: 7,
          title: "Acquired",
        },
      },
    ]);

    // Native AbortSignals may expose only the aborted flag, not throwIfAborted().
    const items = await podcastApi.getEpisodesBatch([42], {
      signal: { aborted: false } as AbortSignal,
    });

    expect(items[0]?.episode.feed_title).toBe("Acquired");
  });

  it("resolves all unique episode IDs through sequential bounded batches", async () => {
    const ids = Array.from({ length: 401 }, (_, index) => index + 1);
    const controller = new AbortController();
    const options = { signal: controller.signal };
    let active = 0;
    let peak = 0;
    apiPostMock.mockImplementation(async (_path, payload) => {
      active += 1;
      peak = Math.max(peak, active);
      await Promise.resolve();
      active -= 1;
      return payload.episode_ids.map((id: number) => ({
        episode: { id, title: `Episode ${id}` },
        feed: { id: 7, title: "Batch feed" },
      }));
    });
    const ingest = vi.fn().mockResolvedValue(undefined);
    const unbind = bindPodcastRecordIngestion(() => ingest);
    try {
      const items = await podcastApi.getEpisodesBatch(
        [...ids, 1, 201],
        options,
      );
      expect(items.map((item) => item.episode.id)).toEqual(ids);
      expect(
        items.every((item) => item.episode.feed_title === "Batch feed"),
      ).toBe(true);
      expect(peak).toBe(1);
      expect(
        apiPostMock.mock.calls.map((call) => call[1].episode_ids.length),
      ).toEqual([200, 200, 1]);
      for (let index = 0; index < 3; index += 1) {
        expect(apiPostMock).toHaveBeenNthCalledWith(
          index + 1,
          "/api/podcast/episodes/batch",
          { episode_ids: ids.slice(index * 200, (index + 1) * 200) },
          options,
        );
      }
      expect(ingest).toHaveBeenCalledTimes(1);
      expect(ingest.mock.calls[0][0]).toHaveLength(401);
    } finally {
      unbind();
    }
  });

  it("does not request an empty episode batch", async () => {
    await expect(podcastApi.getEpisodesBatch([])).resolves.toEqual([]);
    expect(apiPostMock).not.toHaveBeenCalled();
  });

  it("rejects a failed chunk without ingesting a partial collection", async () => {
    const failure = new Error("Batch unavailable");
    apiPostMock.mockResolvedValueOnce([{ episode: { id: 1, title: "One" } }]);
    apiPostMock.mockRejectedValueOnce(failure);
    const ingest = vi.fn();
    const unbind = bindPodcastRecordIngestion(() => ingest);
    try {
      await expect(
        podcastApi.getEpisodesBatch(
          Array.from({ length: 201 }, (_, index) => index + 1),
        ),
      ).rejects.toBe(failure);
      expect(apiPostMock).toHaveBeenCalledTimes(2);
      expect(ingest).not.toHaveBeenCalled();
    } finally {
      unbind();
    }
  });

  it.each(["runtime", "abort", "native abort"])(
    "stops later chunks after %s retirement",
    async (reason) => {
      let current = true;
      captureRuntimeGuardMock.mockReturnValue(() => current);
      const controller = new AbortController();
      const nativeSignal = { aborted: false };
      apiPostMock.mockImplementationOnce(async () => {
        if (reason === "runtime") current = false;
        else if (reason === "native abort") nativeSignal.aborted = true;
        else controller.abort();
        return [];
      });
      const ingest = vi.fn();
      const unbind = bindPodcastRecordIngestion(() => ingest);
      try {
        await expect(
          podcastApi.getEpisodesBatch(
            Array.from({ length: 201 }, (_, index) => index + 1),
            {
              signal:
                reason === "native abort"
                  ? (nativeSignal as AbortSignal)
                  : controller.signal,
            },
          ),
        ).rejects.toMatchObject({
          name: reason === "runtime" ? "AuthRuntimeChangedError" : "AbortError",
        });
        expect(apiPostMock).toHaveBeenCalledTimes(1);
        expect(ingest).not.toHaveBeenCalled();
      } finally {
        unbind();
      }
    },
  );

  it("requests web-aligned podcast discovery categories and filters", async () => {
    apiGetMock.mockResolvedValue([]);

    await podcastApi.getCategories();
    await podcastApi.getTrending(20, "1304");
    await podcastApi.search("speech & sound", 12, "1304");

    expect(apiGetMock).toHaveBeenNthCalledWith(1, "/api/podcast/categories");
    expect(apiGetMock).toHaveBeenNthCalledWith(
      2,
      "/api/podcast/trending?limit=20&category=1304",
    );
    expect(apiGetMock).toHaveBeenNthCalledWith(
      3,
      "/api/podcast/search?q=speech+%26+sound&limit=12&category=1304",
    );
  });

  it("sends the backend position sync payload shape", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1710000000000);

    await podcastApi.syncPosition(42, 12.5, "device-a", "ios");

    expect(apiPostMock).toHaveBeenCalledWith(
      "/api/podcast/episode/42/position/sync",
      {
        position_seconds: 12.5,
        timestamp: 1710000000000,
        device_id: "device-a",
        device_type: "ios",
        playback_rate: 1,
      },
      undefined,
    );
  });

  it("sends the original observation time and cancellation signal on position replay", async () => {
    const signal = new AbortController().signal;
    const rewind = {
      timestamp: 1710000000123,
      position_seconds: 8.5,
      duration: 120,
      device_id: "device-a",
      device_type: "ios",
      playback_rate: 1.5,
      is_finished: false,
    };
    await podcastApi.syncObservedPosition(42, rewind, { signal });
    expect(apiPostMock).toHaveBeenCalledWith(
      "/api/podcast/episode/42/position/sync",
      rewind,
      { signal },
    );
  });

  it("reads typed episode position preflight state", async () => {
    const state = {
      exists: true,
      position_seconds: 12.5,
      duration_seconds: 100,
      is_finished: false,
      last_synced_at: "2026-06-05T10:00:00Z",
      server_timestamp: 1780653600000,
      progress_version: 3,
      progress_percent: 12.5,
    };
    apiGetMock.mockResolvedValue(state);

    await expect(podcastApi.getPositionPreflight(42)).resolves.toEqual(state);

    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/podcast/episode/42/position",
      { signal: expect.any(AbortSignal) },
    );
  });

  it("releases a stalled native preflight so the pending fact can be retried", async () => {
    vi.useFakeTimers();
    try {
      apiGetMock.mockReturnValueOnce(new Promise(() => {}));
      const pending = expect(
        podcastApi.getPositionPreflight(42),
      ).rejects.toMatchObject({ code: "network.timeout" });
      await vi.advanceTimersByTimeAsync(15_000);
      await pending;
      expect(apiGetMock.mock.calls[0][1].signal.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("requests batch podcast playback tokens", async () => {
    const tokens = {
      tokens: [
        { episode_id: 42, media_token: "token-42", expires_in: 43200 },
        { episode_id: 43, media_token: "token-43", expires_in: 43200 },
      ],
    };
    apiPostMock.mockResolvedValue(tokens);

    await expect(podcastApi.getPlaybackTokens([42, 43])).resolves.toEqual(
      tokens,
    );
    expect(apiPostMock).toHaveBeenCalledWith(
      "/api/podcast/episodes/playback-tokens",
      { episode_ids: [42, 43] },
    );
  });

  it("sends typed completion sync payload shape", async () => {
    apiPostMock.mockResolvedValue({
      success: true,
      outcome: "applied",
      applied: true,
      equivalent: false,
      conflict: false,
      state: {
        exists: true,
        position_seconds: 99,
        duration_seconds: 100,
        is_finished: true,
        server_timestamp: 1780653600000,
        progress_version: 4,
      },
    });

    const { signal } = new AbortController();
    const response = await podcastApi.syncCompletionPosition(
      42,
      {
        position_seconds: 99,
        duration_seconds: 100,
        timestamp: 1780653600000,
        device_id: "android",
        device_type: "mobile",
        playback_rate: 1.25,
      },
      { signal },
    );

    expect(response.applied).toBe(true);
    expect(response.state.is_finished).toBe(true);
    expect(apiPostMock).toHaveBeenCalledWith(
      "/api/podcast/episode/42/position/completion-sync",
      {
        sync_kind: "completion",
        is_finished: true,
        position_seconds: 99,
        duration_seconds: 100,
        timestamp: 1780653600000,
        device_id: "android",
        device_type: "mobile",
        playback_rate: 1.25,
      },
      { signal },
    );
  });

  it("requires CAS expected state for typed progress repair", async () => {
    apiPostMock.mockResolvedValue({
      success: true,
      outcome: "conflict",
      applied: false,
      equivalent: false,
      conflict: true,
      state: {
        exists: true,
        position_seconds: 50,
        duration_seconds: 100,
        is_finished: false,
        server_timestamp: 1780653600000,
        progress_version: 5,
      },
    });

    const response = await podcastApi.repairPositionConditional(42, {
      position_seconds: 60,
      duration_seconds: 100,
      device_id: "android",
      device_type: "mobile",
      playback_rate: 1,
      expected: {
        exists: true,
        progress_version: 4,
        position_seconds: 40,
        is_finished: false,
      },
    });

    expect(response.conflict).toBe(true);
    expect(apiPostMock).toHaveBeenCalledWith(
      "/api/podcast/episode/42/position/progress-repair",
      {
        sync_kind: "progress_repair",
        position_seconds: 60,
        duration_seconds: 100,
        device_id: "android",
        device_type: "mobile",
        playback_rate: 1,
        progress_update_policy: "repair_if_unchanged",
        expected: {
          exists: true,
          progress_version: 4,
          position_seconds: 40,
          is_finished: false,
        },
      },
      { signal: expect.any(AbortSignal) },
    );
  });

  it("sends typed native listening catch-up payload shape", async () => {
    apiPostMock.mockResolvedValue({
      accepted: true,
      applied_delta_seconds: 40,
      equivalent: false,
    });

    const response = await podcastApi.recordNativeListeningCatchup(42, {
      idempotency_key: "scope:run-1:progress:12",
      from_position_seconds: 20,
      to_position_seconds: 70,
      occurred_at: 1780653600000,
      playback_rate: 1.25,
      listening_mode: "normal",
      timezone: "America/Los_Angeles",
    });

    expect(response.applied_delta_seconds).toBe(40);
    expect(apiPostMock).toHaveBeenCalledWith(
      "/api/podcast/episode/42/listening/native-catchup",
      {
        sync_kind: "native_listening_catchup",
        idempotency_key: "scope:run-1:progress:12",
        from_position_seconds: 20,
        to_position_seconds: 70,
        occurred_at: 1780653600000,
        playback_rate: 1.25,
        listening_mode: "normal",
        timezone: "America/Los_Angeles",
      },
      { signal: expect.any(AbortSignal) },
    );
  });

  it("starts a production-owned podcast transcription job", async () => {
    apiPostMock.mockResolvedValue({
      status: "pending",
      message: "Transcription queued.",
    });

    const response = await podcastApi.startTranscriptionJob(42, {
      force: true,
    });

    expect(apiPostMock).toHaveBeenCalledWith(
      "/api/podcast/episode/42/transcription-job",
      { force: true, executor: "server" },
    );
    expect(response).toEqual({
      status: "pending",
      message: "Transcription queued.",
    });
  });

  it("reads active and terminal podcast transcription jobs", async () => {
    apiGetMock
      .mockResolvedValueOnce({
        id: "job-42",
        episode_id: 42,
        status: "running",
      })
      .mockResolvedValueOnce({
        id: "job/42",
        episode_id: 42,
        status: "failed",
        error_message: "Transcription runtime unavailable",
      });
    apiPostMock.mockResolvedValueOnce({
      jobs: { 42: { id: "job-42", episode_id: 42, status: "running" } },
    });

    await expect(
      podcastApi.getCurrentTranscriptionJob(42),
    ).resolves.toMatchObject({ id: "job-42" });
    await expect(
      podcastApi.getTranscriptionJob("job/42"),
    ).resolves.toMatchObject({
      id: "job/42",
      status: "failed",
    });
    await expect(podcastApi.getTranscriptionJobsBatch([42])).resolves.toEqual({
      jobs: { 42: { id: "job-42", episode_id: 42, status: "running" } },
    });

    expect(apiGetMock).toHaveBeenNthCalledWith(
      1,
      "/api/podcast/transcription-jobs/current?episode_id=42",
    );
    expect(apiGetMock).toHaveBeenNthCalledWith(
      2,
      "/api/podcast/transcription-jobs/job%2F42",
    );
    expect(apiPostMock).toHaveBeenCalledWith(
      "/api/podcast/transcription-jobs/batch",
      { episode_ids: [42] },
    );
  });

  it("calls server-backed playlist endpoints", async () => {
    apiGetMock.mockResolvedValueOnce([]);
    apiPostMock.mockResolvedValueOnce({ id: "pl_1", name: "Focus", items: [] });
    apiPatchMock.mockResolvedValueOnce({
      id: "pl_1",
      name: "Commute",
      items: [],
    });
    apiDeleteMock.mockResolvedValueOnce({ success: true });

    await expect(podcastApi.getPlaylists()).resolves.toEqual([]);
    await expect(podcastApi.createPlaylist("Focus")).resolves.toMatchObject({
      id: "pl_1",
    });
    await expect(
      podcastApi.renamePlaylist("pl_1", "Commute"),
    ).resolves.toMatchObject({
      name: "Commute",
    });
    await expect(podcastApi.deletePlaylist("pl_1")).resolves.toEqual({
      success: true,
    });

    expect(apiGetMock).toHaveBeenCalledWith("/api/podcast/playlists");
    expect(apiPostMock).toHaveBeenCalledWith("/api/podcast/playlists", {
      name: "Focus",
    });
    expect(apiPatchMock).toHaveBeenCalledWith("/api/podcast/playlists/pl_1", {
      name: "Commute",
    });
    expect(apiDeleteMock).toHaveBeenCalledWith("/api/podcast/playlists/pl_1");
  });

  it("imports legacy playlists through the backend", async () => {
    const legacy = [
      {
        id: "pl_old",
        name: "Old",
        created_at: "2026-05-22T08:00:00Z",
        updated_at: "2026-05-22T08:00:00Z",
        items: [{ episode_id: 42, added_at: "2026-05-22T08:00:00Z" }],
      },
    ];
    apiPostMock.mockResolvedValueOnce(legacy);

    await expect(podcastApi.importPlaylists(legacy)).resolves.toEqual(legacy);

    expect(apiPostMock).toHaveBeenCalledWith("/api/podcast/playlists/import", {
      playlists: legacy,
    });
  });

  it("starts exact-audio transcription with a native multipart file reference", async () => {
    const appended: Array<[string, unknown]> = [];
    class FakeFormData {
      append(name: string, value: unknown) {
        appended.push([name, value]);
      }
    }
    const fetchImplementation = vi.fn();
    vi.stubGlobal("FormData", FakeFormData as unknown as typeof FormData);
    authFetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        status: "pending",
        message: "Uploaded audio queued for transcription.",
      }),
    });

    const response = await podcastApi.startMobileTranscriptionJob(
      42,
      { fileUri: "file:///downloads/42.mp3", force: true },
      fetchImplementation,
    );

    expect(authFetchMock).toHaveBeenCalledWith(
      "/api/podcast/episode/42/mobile-transcription-job",
      expect.objectContaining({
        method: "POST",
        body: expect.any(FakeFormData),
      }),
      fetchImplementation,
    );
    expect(appended).toEqual([
      [
        "file",
        { uri: "file:///downloads/42.mp3", name: "42.mp3", type: "audio/mpeg" },
      ],
      ["force", "true"],
    ]);
    expect(response).toEqual({
      status: "pending",
      message: "Uploaded audio queued for transcription.",
    });
  });

  it("surfaces mobile transcription failure detail and status from the backend", async () => {
    authFetchMock.mockResolvedValue(
      Response.json(
        { detail: "faster-whisper is not installed" },
        { status: 503 },
      ),
    );

    await expect(
      podcastApi.startMobileTranscriptionJob(
        42,
        { fileUri: "file:///downloads/42.mp3" },
        vi.fn(),
      ),
    ).rejects.toMatchObject({
      name: "ApiError",
      status: 503,
      message: "faster-whisper is not installed",
    });
  });

  it("preserves a mobile transcription denial without replaying the upload", async () => {
    authFetchMock.mockResolvedValueOnce(
      Response.json(
        {
          error: "feature.unavailable",
          params: { feature: "podcast_transcription" },
          request_id: "request-42",
        },
        { status: 403 },
      ),
    );

    const request = podcastApi.startMobileTranscriptionJob(
      42,
      { fileUri: "file:///downloads/42.mp3" },
      vi.fn(),
    );

    await expect(request).rejects.toBeInstanceOf(ApiError);
    await expect(request).rejects.toMatchObject({
      status: 403,
      code: "feature.unavailable",
      params: { feature: "podcast_transcription" },
      requestId: "request-42",
      message: "Failed to start mobile transcription",
    });
    expect(authFetchMock).toHaveBeenCalledTimes(1);
  });

  it("serializes channel source order for filtered current-list playback", async () => {
    apiPostMock.mockResolvedValue({ session_id: 123 });

    await podcastApi.session.startV2(
      42,
      "normal",
      {
        mode: "channel",
        feedId: 7,
        feedTitle: "Filtered Feed",
        sourceOrder: {
          progress_filter: "unfinished",
          query: "focus",
        },
        queue: [
          {
            id: 42,
            guid: "guid-42",
            title: "Episode 42",
            audio_url: "https://example.com/42.mp3",
            transcript_status: "none",
            position_seconds: 0,
            is_finished: false,
          },
        ],
      },
      "Asia/Shanghai",
    );

    expect(apiPostMock).toHaveBeenCalledWith("/api/podcast/session/start-v2", {
      episode_id: 42,
      listening_mode: "normal",
      timezone: "Asia/Shanghai",
      order_mode: "ordered",
      playback_mode: "channel",
      playlist_id: null,
      source_id: "7",
      source_name: "Filtered Feed",
      source_order: {
        progress_filter: "unfinished",
        query: "focus",
      },
      source_type: "channel",
    });
  });

  it("attaches channel names to every episode in the current podcast list", async () => {
    const current = {
      episode: {
        id: 42,
        guid: "episode-42",
        title: "Current episode",
        audio_url: "https://cdn.example.com/42.mp3",
        transcript_status: "none",
        position_seconds: 0,
        is_finished: false,
      },
      feed: { id: 7, title: "Acquired", rss_url: "https://example.com/a.xml" },
    };
    const next = {
      episode: {
        id: 43,
        guid: "episode-43",
        title: "Next episode",
        audio_url: "https://cdn.example.com/43.mp3",
        transcript_status: "none",
        position_seconds: 0,
        is_finished: false,
      },
      feed: {
        id: 8,
        title: "Decoder Ring",
        rss_url: "https://example.com/d.xml",
      },
    };
    apiGetMock.mockResolvedValue({
      source_type: "playlist",
      source_id: "pl_1",
      source_name: "Favorites",
      order_mode: "ordered",
      current_episode_id: 42,
      current_episode: current,
      upcoming: [next],
      items: [current, next],
      is_complete: false,
    });

    const list = await podcastApi.session.getCurrentList(2);

    expect([
      list.current_episode.episode.feed_title,
      list.upcoming[0]?.episode.feed_title,
      list.items?.[0]?.episode.feed_title,
      list.items?.[1]?.episode.feed_title,
    ]).toEqual(["Acquired", "Decoder Ring", "Acquired", "Decoder Ring"]);
  });

  it("attaches the channel name to the next current-list episode", async () => {
    apiGetMock.mockResolvedValue({
      episode: {
        id: 43,
        guid: "episode-43",
        title: "Next episode",
        audio_url: "https://cdn.example.com/43.mp3",
        transcript_status: "none",
        position_seconds: 0,
        is_finished: false,
      },
      feed: {
        id: 8,
        title: "Decoder Ring",
        rss_url: "https://example.com/d.xml",
      },
    });

    const item = await podcastApi.session.getCurrentListNext(42);

    expect(item?.episode.feed_title).toBe("Decoder Ring");
  });
});

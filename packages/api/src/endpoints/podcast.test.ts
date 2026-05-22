import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { apiDeleteMock, apiGetMock, apiPatchMock, apiPostMock, authFetchMock } =
  vi.hoisted(() => ({
    apiDeleteMock: vi.fn(),
    apiGetMock: vi.fn(),
    apiPatchMock: vi.fn(),
    apiPostMock: vi.fn(),
    authFetchMock: vi.fn(),
  }));

vi.mock("../auth", () => ({
  apiDelete: apiDeleteMock,
  apiGet: apiGetMock,
  apiPatch: apiPatchMock,
  apiPost: apiPostMock,
  authFetch: authFetchMock,
}));

import { podcastApi } from "./podcast";

describe("podcastApi", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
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
    );
  });

  it("starts a production-owned podcast transcription job", async () => {
    apiPostMock.mockResolvedValue({
      status: "pending",
      message: "Transcription queued.",
    });

    const response = await podcastApi.startTranscriptionJob(42, { force: true });

    expect(apiPostMock).toHaveBeenCalledWith(
      "/api/podcast/episode/42/transcription-job",
      { force: true },
    );
    expect(response).toEqual({
      status: "pending",
      message: "Transcription queued.",
    });
  });

  it("calls server-backed playlist endpoints", async () => {
    apiGetMock.mockResolvedValueOnce([]);
    apiPostMock.mockResolvedValueOnce({ id: "pl_1", name: "Focus", items: [] });
    apiPatchMock.mockResolvedValueOnce({ id: "pl_1", name: "Commute", items: [] });
    apiDeleteMock.mockResolvedValueOnce({ success: true });

    await expect(podcastApi.getPlaylists()).resolves.toEqual([]);
    await expect(podcastApi.createPlaylist("Focus")).resolves.toMatchObject({
      id: "pl_1",
    });
    await expect(podcastApi.renamePlaylist("pl_1", "Commute")).resolves.toMatchObject({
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

  it("uploads downloaded mobile audio to start exact-audio transcription", async () => {
    const appended: Array<[string, unknown]> = [];
    class FakeFormData {
      append(name: string, value: unknown) {
        appended.push([name, value]);
      }
    }
    vi.stubGlobal("FormData", FakeFormData as unknown as typeof FormData);
    authFetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        status: "pending",
        message: "Uploaded audio queued for transcription.",
      }),
    });

    const response = await podcastApi.startMobileTranscriptionJob(42, {
      fileUri: "file:///downloads/42.mp3",
      fileName: "42.mp3",
      mimeType: "audio/mpeg",
      force: true,
    });

    expect(authFetchMock).toHaveBeenCalledWith(
      "/api/podcast/episode/42/mobile-transcription-job",
      expect.objectContaining({
        method: "POST",
        body: expect.any(FakeFormData),
      }),
    );
    expect(appended).toEqual([
      [
        "file",
        {
          uri: "file:///downloads/42.mp3",
          name: "42.mp3",
          type: "audio/mpeg",
        },
      ],
      ["force", "true"],
    ]);
    expect(response).toEqual({
      status: "pending",
      message: "Uploaded audio queued for transcription.",
    });
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  addEpisodeToPodcastPlaylistMock,
  createPodcastPlaylistMock,
  deletePodcastPlaylistMock,
  getPodcastPlaylistMock,
  getPodcastPlaylistsMock,
  importPodcastPlaylistsMock,
  moveEpisodeInPodcastPlaylistMock,
  removeEpisodeFromPodcastPlaylistMock,
  renamePodcastPlaylistMock,
} = vi.hoisted(() => ({
  addEpisodeToPodcastPlaylistMock: vi.fn(),
  createPodcastPlaylistMock: vi.fn(),
  deletePodcastPlaylistMock: vi.fn(),
  getPodcastPlaylistMock: vi.fn(),
  getPodcastPlaylistsMock: vi.fn(),
  importPodcastPlaylistsMock: vi.fn(),
  moveEpisodeInPodcastPlaylistMock: vi.fn(),
  removeEpisodeFromPodcastPlaylistMock: vi.fn(),
  renamePodcastPlaylistMock: vi.fn(),
}));

vi.mock("../api/podcast", () => ({
  addEpisodeToPodcastPlaylist: addEpisodeToPodcastPlaylistMock,
  createPodcastPlaylist: createPodcastPlaylistMock,
  deletePodcastPlaylist: deletePodcastPlaylistMock,
  getPodcastPlaylist: getPodcastPlaylistMock,
  getPodcastPlaylists: getPodcastPlaylistsMock,
  importPodcastPlaylists: importPodcastPlaylistsMock,
  moveEpisodeInPodcastPlaylist: moveEpisodeInPodcastPlaylistMock,
  removeEpisodeFromPodcastPlaylist: removeEpisodeFromPodcastPlaylistMock,
  renamePodcastPlaylist: renamePodcastPlaylistMock,
}));

import { createPlaylist, getPlaylists } from "./podcastPlaylists";

describe("podcastPlaylists", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  it("imports legacy localStorage playlists before loading server playlists", async () => {
    localStorage.setItem(
      "podcast_playlists_v1",
      JSON.stringify([
        {
          id: "pl_old",
          name: "Old list",
          createdAt: "2026-05-22T08:00:00Z",
          updatedAt: "2026-05-22T08:00:00Z",
          items: [{ episodeId: 42, addedAt: "2026-05-22T08:00:00Z" }],
        },
      ]),
    );
    getPodcastPlaylistsMock.mockResolvedValueOnce([
      {
        id: "pl_old",
        name: "Old list",
        is_default: false,
        created_at: "2026-05-22T08:00:00Z",
        updated_at: "2026-05-22T08:00:00Z",
        items: [{ episode_id: 42, added_at: "2026-05-22T08:00:00Z" }],
      },
    ]);

    const playlists = await getPlaylists();

    expect(importPodcastPlaylistsMock).toHaveBeenCalledWith([
      {
        id: "pl_old",
        name: "Old list",
        is_default: false,
        created_at: "2026-05-22T08:00:00Z",
        updated_at: "2026-05-22T08:00:00Z",
        items: [{ episode_id: 42, added_at: "2026-05-22T08:00:00Z" }],
      },
    ]);
    expect(localStorage.getItem("podcast_playlists_v1_imported_to_server")).toBe(
      "true",
    );
    expect(playlists[0].items[0].episodeId).toBe(42);
  });

  it("uses the sidecar API for playlists in Local-Only mode", async () => {
    getPodcastPlaylistsMock.mockResolvedValueOnce([
      {
        id: "local_podcast_playlist_1",
        name: "Old list",
        is_default: false,
        created_at: "2026-05-22T08:00:00Z",
        updated_at: "2026-05-22T08:00:00Z",
        items: [{ episode_id: 42, added_at: "2026-05-22T08:00:00Z" }],
      },
    ]);
    localStorage.setItem(
      "podcast_playlists_v1",
      JSON.stringify([
        {
          id: "pl_old",
          name: "Old list",
          createdAt: "2026-05-22T08:00:00Z",
          updatedAt: "2026-05-22T08:00:00Z",
          items: [{ episodeId: 42, addedAt: "2026-05-22T08:00:00Z" }],
        },
      ]),
    );

    const playlists = await getPlaylists();

    expect(importPodcastPlaylistsMock).toHaveBeenCalledWith([
      {
        id: "pl_old",
        name: "Old list",
        is_default: false,
        created_at: "2026-05-22T08:00:00Z",
        updated_at: "2026-05-22T08:00:00Z",
        items: [{ episode_id: 42, added_at: "2026-05-22T08:00:00Z" }],
      },
    ]);
    expect(getPodcastPlaylistsMock).toHaveBeenCalled();
    expect(localStorage.getItem("podcast_playlists_v1_imported_to_server")).toBe(
      "true",
    );
    expect(
      localStorage.getItem("podcast_playlists_v1_imported_to_desktop_local"),
    ).toBeNull();
    expect(playlists[0].items[0].episodeId).toBe(42);
  });

  it("creates playlists through the sidecar API", async () => {
    createPodcastPlaylistMock.mockResolvedValueOnce({
      id: "podcast_playlist_2",
      name: "Focus",
      is_default: false,
      created_at: "2026-05-22T08:00:00Z",
      updated_at: "2026-05-22T08:00:00Z",
      items: [],
    });

    const playlist = await createPlaylist(" Focus ");

    expect(createPodcastPlaylistMock).toHaveBeenCalledWith("Focus");
    expect(playlist.id).toBe("podcast_playlist_2");
  });
});

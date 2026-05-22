import { beforeEach, describe, expect, it, vi } from "vitest";

const asyncStorage = vi.hoisted(() => ({
  getItem: vi.fn(),
  setItem: vi.fn(),
}));

const persistenceScope = vi.hoisted(() => ({
  migrateLegacyStorageKey: vi.fn(),
  resolveScopedPersistenceKey: vi.fn(),
}));

const podcastApi = vi.hoisted(() => ({
  createPlaylist: vi.fn(),
  addEpisodeToPlaylist: vi.fn(),
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: asyncStorage,
}));

vi.mock("../lib/persistenceScope", () => persistenceScope);

vi.mock("@lumoralingo/api", () => ({
  podcastApi,
}));

import { createPlaylistWithEpisode } from "./podcastPlaylists";

describe("podcastPlaylists", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    persistenceScope.resolveScopedPersistenceKey.mockResolvedValue(
      "scoped:mobile:podcast:playlists:v1",
    );
    persistenceScope.migrateLegacyStorageKey.mockResolvedValue(undefined);
    asyncStorage.getItem.mockResolvedValue(null);
    asyncStorage.setItem.mockResolvedValue(undefined);
  });

  it("creates a playlist and adds the episode in one user action", async () => {
    podcastApi.createPlaylist.mockResolvedValue({
      id: "pl_1",
      name: "Morning Review",
      created_at: "2026-05-22T08:00:00Z",
      updated_at: "2026-05-22T08:00:00Z",
      items: [],
    });
    podcastApi.addEpisodeToPlaylist.mockResolvedValue({
      id: "pl_1",
      name: "Morning Review",
      created_at: "2026-05-22T08:00:00Z",
      updated_at: "2026-05-22T08:00:01Z",
      items: [{ episode_id: 42, added_at: "2026-05-22T08:00:01Z" }],
    });

    const playlist = await createPlaylistWithEpisode("Morning Review", 42);

    expect(podcastApi.createPlaylist).toHaveBeenCalledWith("Morning Review");
    expect(podcastApi.addEpisodeToPlaylist).toHaveBeenCalledWith("pl_1", 42);
    expect(playlist.name).toBe("Morning Review");
    expect(playlist.items).toHaveLength(1);
    expect(playlist.items[0]?.episodeId).toBe(42);
    expect(asyncStorage.setItem).not.toHaveBeenCalled();
  });
});

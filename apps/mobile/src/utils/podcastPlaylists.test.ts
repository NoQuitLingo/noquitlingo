import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@noquitlingo/shared/client-cache";
let cache: ClientReadCache;
vi.mock("../lib/mobileClientCache", () => ({
  getMobileClientCache: () => cache,
}));
afterEach(() => cache?.dispose());

const mobileStorageAsync = vi.hoisted(() => ({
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
  getPlaylist: vi.fn(),
  moveEpisodeInPlaylist: vi.fn(),
  removeEpisodeFromPlaylist: vi.fn(),
}));

vi.mock("../lib/mmkvStorage", () => ({
  mobileStorageAsync,
}));

vi.mock("../lib/persistenceScope", () => persistenceScope);

vi.mock("@noquitlingo/api", () => ({
  podcastApi,
}));

import {
  createPlaylistWithEpisode,
  pruneMissingEpisodesFromPlaylist,
  reorderEpisodeInPlaylist,
} from "./podcastPlaylists";

describe("podcastPlaylists", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope("account-a");
    persistenceScope.resolveScopedPersistenceKey.mockResolvedValue(
      "scoped:mobile:podcast:playlists:v1",
    );
    persistenceScope.migrateLegacyStorageKey.mockResolvedValue(undefined);
    mobileStorageAsync.getItem.mockResolvedValue(null);
    mobileStorageAsync.setItem.mockResolvedValue(undefined);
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
    expect(mobileStorageAsync.setItem).not.toHaveBeenCalled();
  });

  it("prunes playlist entries that no longer resolve to episodes", async () => {
    podcastApi.getPlaylist.mockResolvedValue({
      id: "pl_1",
      name: "Morning Review",
      created_at: "2026-05-22T08:00:00Z",
      updated_at: "2026-05-22T08:00:00Z",
      items: [1, 2, 3].map((episodeId) => ({
        episode_id: episodeId,
        added_at: "2026-05-22T08:00:01Z",
      })),
    });
    podcastApi.removeEpisodeFromPlaylist.mockResolvedValue({
      id: "pl_1",
      name: "Morning Review",
      created_at: "2026-05-22T08:00:00Z",
      updated_at: "2026-05-22T08:01:00Z",
      items: [1, 3].map((episodeId) => ({
        episode_id: episodeId,
        added_at: "2026-05-22T08:00:01Z",
      })),
    });

    const result = await pruneMissingEpisodesFromPlaylist("pl_1", [1, 3]);

    expect(podcastApi.removeEpisodeFromPlaylist).toHaveBeenCalledWith(
      "pl_1",
      2,
    );
    expect(result.removedCount).toBe(1);
    expect(result.playlist.items.map((item) => item.episodeId)).toEqual([1, 3]);
  });

  it("persists a dragged episode across every crossed position", async () => {
    const playlist = {
      id: "pl_1",
      name: "Morning Review",
      createdAt: "2026-05-22T08:00:00Z",
      updatedAt: "2026-05-22T08:00:00Z",
      items: [1, 2, 3].map((episodeId) => ({
        episodeId,
        addedAt: "2026-05-22T08:00:01Z",
      })),
    };
    podcastApi.moveEpisodeInPlaylist
      .mockResolvedValueOnce({
        id: "pl_1",
        name: "Morning Review",
        created_at: "2026-05-22T08:00:00Z",
        updated_at: "2026-05-22T08:01:00Z",
        items: [2, 1, 3].map((episodeId) => ({
          episode_id: episodeId,
          added_at: "2026-05-22T08:00:01Z",
        })),
      })
      .mockResolvedValueOnce({
        id: "pl_1",
        name: "Morning Review",
        created_at: "2026-05-22T08:00:00Z",
        updated_at: "2026-05-22T08:01:01Z",
        items: [2, 3, 1].map((episodeId) => ({
          episode_id: episodeId,
          added_at: "2026-05-22T08:00:01Z",
        })),
      });

    const reordered = await reorderEpisodeInPlaylist(playlist, 1, 0, 2);

    expect(podcastApi.moveEpisodeInPlaylist).toHaveBeenNthCalledWith(
      1,
      "pl_1",
      1,
      "down",
    );
    expect(podcastApi.moveEpisodeInPlaylist).toHaveBeenNthCalledWith(
      2,
      "pl_1",
      1,
      "down",
    );
    expect(reordered.items.map((item) => item.episodeId)).toEqual([2, 3, 1]);
  });
});

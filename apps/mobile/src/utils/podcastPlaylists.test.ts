import { beforeEach, describe, expect, it, vi } from "vitest";

const asyncStorage = vi.hoisted(() => ({
  getItem: vi.fn(),
  setItem: vi.fn(),
}));

const persistenceScope = vi.hoisted(() => ({
  migrateLegacyStorageKey: vi.fn(),
  resolveScopedPersistenceKey: vi.fn(),
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: asyncStorage,
}));

vi.mock("../lib/persistenceScope", () => persistenceScope);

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
    const playlist = await createPlaylistWithEpisode("Morning Review", 42);

    expect(playlist.name).toBe("Morning Review");
    expect(playlist.items).toHaveLength(1);
    expect(playlist.items[0]?.episodeId).toBe(42);

    const savedPlaylists = JSON.parse(asyncStorage.setItem.mock.lastCall?.[1]);
    expect(savedPlaylists[0]).toMatchObject({
      id: playlist.id,
      name: "Morning Review",
      items: [{ episodeId: 42, addedAt: playlist.items[0]?.addedAt }],
    });
  });
});

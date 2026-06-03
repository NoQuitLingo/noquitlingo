import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  ApiError,
  podcastApi,
  type PodcastPlaylist as ServerPodcastPlaylist,
} from "@lumoralingo/api";
import {
  migrateLegacyStorageKey,
  resolveScopedPersistenceKey,
} from "../lib/persistenceScope";

export interface PodcastPlaylistItem {
  episodeId: number;
  addedAt: string;
}

export interface PodcastPlaylist {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  isDefault?: boolean;
  items: PodcastPlaylistItem[];
}

const STORAGE_KEY = "podcast_playlists_v1";
const IMPORT_MARKER_SCOPE = "mobile:podcast:playlists:server-imported";

async function resolveStorageKey() {
  const scopedKey = await resolveScopedPersistenceKey(
    "mobile:podcast:playlists",
    "v1",
  );
  await migrateLegacyStorageKey(scopedKey, STORAGE_KEY);
  return scopedKey;
}

async function resolveImportMarkerKey() {
  return resolveScopedPersistenceKey(IMPORT_MARKER_SCOPE, "v1");
}

async function loadRaw(): Promise<PodcastPlaylist[]> {
  try {
    const data = await AsyncStorage.getItem(await resolveStorageKey());
    if (!data) return [];
    const parsed = JSON.parse(data);
    return Array.isArray(parsed) ? (parsed as PodcastPlaylist[]) : [];
  } catch {
    return [];
  }
}

function fromServerPlaylist(playlist: ServerPodcastPlaylist): PodcastPlaylist {
  return {
    id: playlist.id,
    name: playlist.name,
    createdAt: playlist.created_at,
    updatedAt: playlist.updated_at,
    isDefault: Boolean(playlist.is_default),
    items: playlist.items.map((item) => ({
      episodeId: item.episode_id,
      addedAt: item.added_at,
    })),
  };
}

function toServerPlaylist(playlist: PodcastPlaylist): ServerPodcastPlaylist {
  return {
    id: playlist.id,
    name: playlist.name,
    is_default: Boolean(playlist.isDefault),
    created_at: playlist.createdAt,
    updated_at: playlist.updatedAt,
    items: playlist.items.map((item) => ({
      episode_id: item.episodeId,
      added_at: item.addedAt,
    })),
  };
}

async function importLegacyPlaylistsOnce(): Promise<void> {
  const markerKey = await resolveImportMarkerKey();
  if ((await AsyncStorage.getItem(markerKey)) === "true") {
    return;
  }

  const legacyPlaylists = await loadRaw();
  if (legacyPlaylists.length === 0) {
    return;
  }

  await podcastApi.importPlaylists(legacyPlaylists.map(toServerPlaylist));
  await AsyncStorage.setItem(markerKey, "true");
}

export async function getPlaylists(): Promise<PodcastPlaylist[]> {
  await importLegacyPlaylistsOnce();
  const playlists = (await podcastApi.getPlaylists()).map(fromServerPlaylist);
  return playlists.sort((a, b) => {
    if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
    const aTime = new Date(a.updatedAt).getTime();
    const bTime = new Date(b.updatedAt).getTime();
    return bTime - aTime;
  });
}

export async function getPlaylistById(
  playlistId: string,
): Promise<PodcastPlaylist | null> {
  await importLegacyPlaylistsOnce();
  try {
    return fromServerPlaylist(await podcastApi.getPlaylist(playlistId));
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return null;
    }
    throw error;
  }
}

export async function createPlaylist(name: string): Promise<PodcastPlaylist> {
  const trimmed = name.trim();
  if (!trimmed) {
    throw new Error("Playlist name is required");
  }
  await importLegacyPlaylistsOnce();
  return fromServerPlaylist(await podcastApi.createPlaylist(trimmed));
}

export async function createPlaylistWithEpisode(
  name: string,
  episodeId: number,
): Promise<PodcastPlaylist> {
  const trimmed = name.trim();
  if (!trimmed) {
    throw new Error("Playlist name is required");
  }

  await importLegacyPlaylistsOnce();
  const playlist = await podcastApi.createPlaylist(trimmed);
  return fromServerPlaylist(
    await podcastApi.addEpisodeToPlaylist(playlist.id, episodeId),
  );
}

export async function deletePlaylist(playlistId: string): Promise<void> {
  await importLegacyPlaylistsOnce();
  await podcastApi.deletePlaylist(playlistId);
}

export async function renamePlaylist(
  playlistId: string,
  name: string,
): Promise<PodcastPlaylist> {
  const trimmed = name.trim();
  if (!trimmed) {
    throw new Error("Playlist name is required");
  }

  await importLegacyPlaylistsOnce();
  return fromServerPlaylist(
    await podcastApi.renamePlaylist(playlistId, trimmed),
  );
}

export async function addEpisodeToPlaylist(
  playlistId: string,
  episodeId: number,
): Promise<PodcastPlaylist> {
  await importLegacyPlaylistsOnce();
  return fromServerPlaylist(
    await podcastApi.addEpisodeToPlaylist(playlistId, episodeId),
  );
}

export async function appendEpisodeToPlayQueueForPlay(
  episodeId: number,
): Promise<PodcastPlaylist> {
  await importLegacyPlaylistsOnce();
  return fromServerPlaylist(
    await podcastApi.appendEpisodeToPlayQueueForPlay(episodeId),
  );
}

export async function removeEpisodeFromPlaylist(
  playlistId: string,
  episodeId: number,
): Promise<PodcastPlaylist> {
  await importLegacyPlaylistsOnce();
  return fromServerPlaylist(
    await podcastApi.removeEpisodeFromPlaylist(playlistId, episodeId),
  );
}

export async function moveEpisodeInPlaylist(
  playlistId: string,
  episodeId: number,
  direction: "up" | "down",
): Promise<PodcastPlaylist> {
  await importLegacyPlaylistsOnce();
  return fromServerPlaylist(
    await podcastApi.moveEpisodeInPlaylist(playlistId, episodeId, direction),
  );
}

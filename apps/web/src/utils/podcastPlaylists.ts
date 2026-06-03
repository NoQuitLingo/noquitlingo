import { ApiError } from "../api/auth";
import {
  addEpisodeToPodcastPlaylist,
  createPodcastPlaylist,
  deletePodcastPlaylist,
  getPodcastPlaylist,
  getPodcastPlaylists,
  importPodcastPlaylists,
  appendEpisodeToPlayQueueForPlay as appendEpisodeToPlayQueueForPlayApi,
  moveEpisodeInPodcastPlaylist,
  removeEpisodeFromPodcastPlaylist,
  renamePodcastPlaylist,
  type PodcastPlaylistResponse,
} from "../api/podcast";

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
const IMPORT_MARKER_KEY = "podcast_playlists_v1_imported_to_server";

function canUseLocalStorage(): boolean {
  return typeof localStorage !== "undefined";
}

function loadLegacyRaw(): PodcastPlaylist[] {
  try {
    if (!canUseLocalStorage()) return [];
    const data = localStorage.getItem(STORAGE_KEY);
    if (!data) return [];
    const parsed = JSON.parse(data);
    if (!Array.isArray(parsed)) return [];
    return parsed as PodcastPlaylist[];
  } catch {
    return [];
  }
}

function fromServerPlaylist(playlist: PodcastPlaylistResponse): PodcastPlaylist {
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

function toServerPlaylist(playlist: PodcastPlaylist): PodcastPlaylistResponse {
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

function sortPlaylists(playlists: PodcastPlaylist[]): PodcastPlaylist[] {
  return playlists.sort((a, b) => {
    if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
    const aTime = new Date(a.updatedAt).getTime();
    const bTime = new Date(b.updatedAt).getTime();
    return bTime - aTime;
  });
}

async function importLegacyPlaylistsOnce(): Promise<void> {
  if (!canUseLocalStorage()) return;
  if (localStorage.getItem(IMPORT_MARKER_KEY) === "true") return;

  const legacyPlaylists = loadLegacyRaw();
  if (legacyPlaylists.length === 0) return;

  await importPodcastPlaylists(legacyPlaylists.map(toServerPlaylist));
  localStorage.setItem(IMPORT_MARKER_KEY, "true");
}

export async function getPlaylists(): Promise<PodcastPlaylist[]> {
  await importLegacyPlaylistsOnce();
  const playlists = await getPodcastPlaylists();
  return sortPlaylists(playlists.map(fromServerPlaylist));
}

export async function getPlaylistById(
  playlistId: string,
): Promise<PodcastPlaylist | null> {
  await importLegacyPlaylistsOnce();
  try {
    return fromServerPlaylist(await getPodcastPlaylist(playlistId));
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
  return fromServerPlaylist(await createPodcastPlaylist(trimmed));
}

export async function deletePlaylist(playlistId: string): Promise<void> {
  await deletePodcastPlaylist(playlistId);
}

export async function renamePlaylist(
  playlistId: string,
  name: string,
): Promise<PodcastPlaylist> {
  const trimmed = name.trim();
  if (!trimmed) {
    throw new Error("Playlist name is required");
  }
  return fromServerPlaylist(await renamePodcastPlaylist(playlistId, trimmed));
}

export async function addEpisodeToPlaylist(
  playlistId: string,
  episodeId: number,
): Promise<PodcastPlaylist> {
  return fromServerPlaylist(
    await addEpisodeToPodcastPlaylist(playlistId, episodeId),
  );
}

export async function appendEpisodeToPlayQueueForPlay(
  episodeId: number,
): Promise<PodcastPlaylist> {
  return fromServerPlaylist(
    await appendEpisodeToPlayQueueForPlayApi(episodeId),
  );
}

export async function removeEpisodeFromPlaylist(
  playlistId: string,
  episodeId: number,
): Promise<PodcastPlaylist> {
  return fromServerPlaylist(
    await removeEpisodeFromPodcastPlaylist(playlistId, episodeId),
  );
}

export async function moveEpisodeInPlaylist(
  playlistId: string,
  episodeId: number,
  direction: "up" | "down",
): Promise<PodcastPlaylist> {
  return fromServerPlaylist(
    await moveEpisodeInPodcastPlaylist(playlistId, episodeId, direction),
  );
}

export async function pruneMissingEpisodesFromPlaylist(
  playlistId: string,
  existingEpisodeIds: number[],
): Promise<{ playlist: PodcastPlaylist; removedCount: number }> {
  const playlist = await getPlaylistById(playlistId);
  if (!playlist) {
    throw new Error("Playlist not found");
  }

  const existingSet = new Set(existingEpisodeIds);
  const missingItems = playlist.items.filter(
    (item) => !existingSet.has(item.episodeId),
  );
  let current = playlist;
  for (const item of missingItems) {
    current = await removeEpisodeFromPlaylist(playlistId, item.episodeId);
  }

  return { playlist: current, removedCount: missingItems.length };
}

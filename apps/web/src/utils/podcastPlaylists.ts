import { podcastActivity } from "@lumoralingo/shared/current-activity";

import { ApiError } from "../api/auth";
import {
  addEpisodeToPodcastPlaylist,
  createPodcastPlaylist,
  deletePodcastPlaylist,
  getPodcastPlaylist,
  getPodcastPlaylists,
  importPodcastPlaylists,
  moveEpisodeInPodcastPlaylist,
  removeEpisodeFromPodcastPlaylist,
  renamePodcastPlaylist,
  type PodcastPlaylistResponse,
} from "../api/podcast";
import type {
  LocalPodcastEpisodeLike,
  LocalPodcastFeedLike,
} from "./podcastLocalAdapter";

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

function fromServerPlaylist(
  playlist: PodcastPlaylistResponse,
): PodcastPlaylist {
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
  return playlists
    .filter((item) => !item.isDefault)
    .sort((a, b) => {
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
  const playlist = fromServerPlaylist(await createPodcastPlaylist(trimmed));
  podcastActivity.playlistCreated({
    sourceId: "web:podcast-playlists",
    resource: {
      type: "podcast_playlist",
      id: playlist.id,
      title: playlist.name,
    },
    episodeCount: playlist.items.length,
  });
  return playlist;
}

export async function deletePlaylist(
  playlistId: string,
  playlistName?: string,
): Promise<void> {
  await deletePodcastPlaylist(playlistId);
  podcastActivity.playlistDeleted({
    sourceId: "web:podcast-playlists",
    resource: {
      type: "podcast_playlist",
      id: playlistId,
      title: playlistName,
    },
  });
}

export async function renamePlaylist(
  playlistId: string,
  name: string,
): Promise<PodcastPlaylist> {
  const trimmed = name.trim();
  if (!trimmed) {
    throw new Error("Playlist name is required");
  }
  const playlist = fromServerPlaylist(
    await renamePodcastPlaylist(playlistId, trimmed),
  );
  podcastActivity.playlistRenamed({
    sourceId: "web:podcast-playlists",
    resource: {
      type: "podcast_playlist",
      id: playlist.id,
      title: playlist.name,
    },
    name: playlist.name,
  });
  return playlist;
}

export async function addEpisodeToPlaylist(
  playlistId: string,
  episodeId: number,
  episode?: LocalPodcastEpisodeLike | null,
  feed?: LocalPodcastFeedLike | null,
): Promise<PodcastPlaylist> {
  const playlist = fromServerPlaylist(
    await addEpisodeToPodcastPlaylist(playlistId, episodeId),
  );
  const position = playlist.items.findIndex(
    (item) => item.episodeId === episodeId,
  );
  podcastActivity.episodeAddedToPlaylist({
    sourceId: "web:podcast-playlists",
    resource: {
      type: "podcast_episode",
      id: String(episodeId),
      title: episode?.title ?? undefined,
      sourceId: feed?.id === undefined ? undefined : String(feed.id),
      sourceTitle: feed?.title ?? undefined,
    },
    playlistId: playlist.id,
    playlistName: playlist.name,
    position: position >= 0 ? position : undefined,
  });
  return playlist;
}

export async function removeEpisodeFromPlaylist(
  playlistId: string,
  episodeId: number,
  options: { emitActivity?: boolean; episodeTitle?: string } = {},
): Promise<PodcastPlaylist> {
  const playlist = fromServerPlaylist(
    await removeEpisodeFromPodcastPlaylist(playlistId, episodeId),
  );
  if (options.emitActivity !== false) {
    podcastActivity.episodeRemovedFromPlaylist({
      sourceId: "web:podcast-playlists",
      resource: {
        type: "podcast_episode",
        id: String(episodeId),
        title: options.episodeTitle,
      },
      playlistId: playlist.id,
      playlistName: playlist.name,
    });
  }
  return playlist;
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

export async function reorderEpisodeInPlaylist(
  playlist: PodcastPlaylist,
  episodeId: number,
  fromIndex: number,
  toIndex: number,
): Promise<PodcastPlaylist> {
  if (
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= playlist.items.length ||
    toIndex >= playlist.items.length ||
    playlist.items[fromIndex]?.episodeId !== episodeId
  ) {
    throw new Error("Playlist order changed before the episode could be moved");
  }
  if (fromIndex === toIndex) return playlist;

  const direction = toIndex < fromIndex ? "up" : "down";
  let updatedPlaylist = playlist;
  for (let index = 0; index < Math.abs(toIndex - fromIndex); index += 1) {
    updatedPlaylist = await moveEpisodeInPlaylist(
      playlist.id,
      episodeId,
      direction,
    );
  }
  podcastActivity.playlistReordered({
    sourceId: "web:podcast-playlists",
    resource: {
      type: "podcast_playlist",
      id: updatedPlaylist.id,
      title: updatedPlaylist.name,
    },
    episodeId,
    fromIndex,
    toIndex,
  });
  return updatedPlaylist;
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
    current = await removeEpisodeFromPlaylist(playlistId, item.episodeId, {
      emitActivity: false,
    });
  }

  return { playlist: current, removedCount: missingItems.length };
}

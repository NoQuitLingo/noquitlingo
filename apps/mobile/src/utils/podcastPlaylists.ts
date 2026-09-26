import {
  podcastApi,
  type PodcastPlaylist as ServerPodcastPlaylist,
} from "@lumoralingo/api";
import { podcastActivity } from "@lumoralingo/shared/current-activity";
import {
  CacheReadError,
  podcastPlaylistsResource,
  podcastPlaylistResource,
} from "@lumoralingo/shared/client-cache";
import { getMobileClientCache } from "../lib/mobileClientCache";
import { loadOnlinePodcastPreview } from "../features/podcast/podcastReadNetwork";
import {
  migrateLegacyStorageKey,
  resolveScopedPersistenceKey,
} from "../lib/persistenceScope";
import { mobileStorageAsync } from "../lib/mmkvStorage";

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
    const data = await mobileStorageAsync.getItem(await resolveStorageKey());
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
  if ((await mobileStorageAsync.getItem(markerKey)) === "true") {
    return;
  }

  const legacyPlaylists = await loadRaw();
  if (legacyPlaylists.length === 0) {
    return;
  }

  await podcastApi.importPlaylists(legacyPlaylists.map(toServerPlaylist));
  await mobileStorageAsync.setItem(markerKey, "true");
}

const displayPlaylists = (items: ServerPodcastPlaylist[]) =>
  items
    .map(fromServerPlaylist)
    .filter((playlist) => !playlist.isDefault)
    .sort(
      (a, b) =>
        new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
    );

export const createMobilePodcastPlaylistsResource = () =>
  podcastPlaylistsResource(() =>
    loadOnlinePodcastPreview(async () => {
      await importLegacyPlaylistsOnce();
      return podcastApi.getPlaylists();
    }),
  );

export async function getPlaylists(
  options: {
    onCached?: (playlists: PodcastPlaylist[]) => void;
    force?: boolean;
    cacheOnly?: boolean;
  } = {},
): Promise<PodcastPlaylist[]> {
  const result = await getMobileClientCache().read(
    createMobilePodcastPlaylistsResource(),
    {
      force: options.force,
      cacheOnly: options.cacheOnly,
      onCached: (cached) => options.onCached?.(displayPlaylists(cached.data)),
    },
  );
  return displayPlaylists(result.data);
}

/** The hub's serial warmer uses the same display projection as foreground reads. */
export async function prewarmPlaylists(
  signal: AbortSignal,
): Promise<PodcastPlaylist[]> {
  const result = await getMobileClientCache().prefetch(
    createMobilePodcastPlaylistsResource(),
    { signal },
  );
  return displayPlaylists(result.data);
}

export async function getPlaylistById(
  playlistId: string,
  options: {
    force?: boolean;
    onCached?: (playlist: PodcastPlaylist) => void;
  } = {},
): Promise<PodcastPlaylist | null> {
  try {
    const result = await getMobileClientCache().read(
      podcastPlaylistResource(
        () =>
          loadOnlinePodcastPreview(async () => {
            await importLegacyPlaylistsOnce();
            return podcastApi.getPlaylist(playlistId);
          }),
        playlistId,
      ),
      {
        force: options.force,
        onCached: (result) =>
          options.onCached?.(fromServerPlaylist(result.data)),
      },
    );
    return fromServerPlaylist(result.data);
  } catch (error) {
    if (error instanceof CacheReadError && error.code === "not-found")
      return null;
    if (error instanceof CacheReadError && error.code === "unavailable") {
      // The hub already retains membership, so a first offline detail visit
      // can open that playlist even without a separate detail snapshot.
      const playlists = await getPlaylists();
      return playlists.find((playlist) => playlist.id === playlistId) ?? null;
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
  const playlist = fromServerPlaylist(await podcastApi.createPlaylist(trimmed));
  podcastActivity.playlistCreated({
    sourceId: "mobile:podcast-playlists",
    resource: {
      type: "podcast_playlist",
      id: playlist.id,
      title: playlist.name,
    },
    episodeCount: playlist.items.length,
  });
  return playlist;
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
  const created = fromServerPlaylist(await podcastApi.createPlaylist(trimmed));
  podcastActivity.playlistCreated({
    sourceId: "mobile:podcast-playlists",
    resource: {
      type: "podcast_playlist",
      id: created.id,
      title: created.name,
    },
    episodeCount: created.items.length,
  });
  const playlist = fromServerPlaylist(
    await podcastApi.addEpisodeToPlaylist(created.id, episodeId),
  );
  podcastActivity.episodeAddedToPlaylist({
    sourceId: "mobile:podcast-playlists",
    resource: { type: "podcast_episode", id: String(episodeId) },
    playlistId: playlist.id,
    playlistName: playlist.name,
    position: playlist.items.findIndex((item) => item.episodeId === episodeId),
  });
  return playlist;
}

export async function deletePlaylist(
  playlistId: string,
  playlistName?: string,
): Promise<void> {
  await importLegacyPlaylistsOnce();
  await podcastApi.deletePlaylist(playlistId);
  podcastActivity.playlistDeleted({
    sourceId: "mobile:podcast-playlists",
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

  await importLegacyPlaylistsOnce();
  const playlist = fromServerPlaylist(
    await podcastApi.renamePlaylist(playlistId, trimmed),
  );
  podcastActivity.playlistRenamed({
    sourceId: "mobile:podcast-playlists",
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
  episode?: { title?: string; feed_id?: number; feed_title?: string },
): Promise<PodcastPlaylist> {
  await importLegacyPlaylistsOnce();
  const playlist = fromServerPlaylist(
    await podcastApi.addEpisodeToPlaylist(playlistId, episodeId),
  );
  const position = playlist.items.findIndex(
    (item) => item.episodeId === episodeId,
  );
  podcastActivity.episodeAddedToPlaylist({
    sourceId: "mobile:podcast-playlists",
    resource: {
      type: "podcast_episode",
      id: String(episodeId),
      title: episode?.title,
      sourceId:
        episode?.feed_id === undefined ? undefined : String(episode.feed_id),
      sourceTitle: episode?.feed_title,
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
  await importLegacyPlaylistsOnce();
  const playlist = fromServerPlaylist(
    await podcastApi.removeEpisodeFromPlaylist(playlistId, episodeId),
  );
  if (options.emitActivity !== false) {
    podcastActivity.episodeRemovedFromPlaylist({
      sourceId: "mobile:podcast-playlists",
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
  await importLegacyPlaylistsOnce();
  return fromServerPlaylist(
    await podcastApi.moveEpisodeInPlaylist(playlistId, episodeId, direction),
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
    updatedPlaylist = fromServerPlaylist(
      await podcastApi.moveEpisodeInPlaylist(playlist.id, episodeId, direction),
    );
  }
  podcastActivity.playlistReordered({
    sourceId: "mobile:podcast-playlists",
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
  const playlist = fromServerPlaylist(await podcastApi.getPlaylist(playlistId));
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

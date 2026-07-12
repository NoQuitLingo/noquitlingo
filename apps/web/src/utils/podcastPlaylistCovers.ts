import type { PodcastPlaylist } from "./podcastPlaylists";
import {
  resolveListCoverImageUrl,
  type CoverLike,
} from "./coverResource";

const COVER_CANDIDATE_LIMIT = 6;
const COVER_DISPLAY_LIMIT = 3;

export interface PodcastPlaylistCoverBatchItem {
  episode: CoverLike & { id: number };
  feed: CoverLike & { id?: number | null };
}

export function getPodcastPlaylistCoverEpisodeIds(
  playlists: PodcastPlaylist[],
): number[] {
  const episodeIds = new Set<number>();
  playlists.forEach((playlist) => {
    playlist.items
      .slice(0, COVER_CANDIDATE_LIMIT)
      .forEach((item) => episodeIds.add(item.episodeId));
  });
  return [...episodeIds];
}

export function buildPodcastPlaylistCoverMap(
  playlists: PodcastPlaylist[],
  batchItems: PodcastPlaylistCoverBatchItem[],
): Record<string, string[]> {
  const itemByEpisodeId = new Map(
    batchItems.map((item) => [item.episode.id, item]),
  );

  return Object.fromEntries(
    playlists.map((playlist) => {
      const seenUrls = new Set<string>();
      const coverUrls: string[] = [];

      for (const playlistItem of playlist.items.slice(0, COVER_CANDIDATE_LIMIT)) {
        const batchItem = itemByEpisodeId.get(playlistItem.episodeId);
        const coverUrl =
          resolveListCoverImageUrl(batchItem?.episode) ||
          resolveListCoverImageUrl(batchItem?.feed);
        if (!coverUrl || seenUrls.has(coverUrl)) continue;

        seenUrls.add(coverUrl);
        coverUrls.push(coverUrl);
        if (coverUrls.length === COVER_DISPLAY_LIMIT) break;
      }

      return [playlist.id, coverUrls];
    }),
  );
}

import type { PodcastPlaylist } from "../../utils/podcastPlaylists";
import {
  resolvePodcastEpisodeArtworkImageUrl,
  type PodcastArtworkCandidate,
  type PodcastArtworkUrlResolver,
} from "./podcastHomeHelpers";

const COVER_CANDIDATE_LIMIT = 6;
const COVER_DISPLAY_LIMIT = 3;

export interface PodcastPlaylistCoverBatchItem {
  episode: PodcastArtworkCandidate & { id: number };
  feed: PodcastArtworkCandidate & { id?: number | null };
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

export function getPodcastPlaylistCoverDataKey(
  playlists: PodcastPlaylist[],
): string {
  return JSON.stringify(
    playlists
      .map((playlist) => [
        playlist.id,
        playlist.items
          .slice(0, COVER_CANDIDATE_LIMIT)
          .map((item) => item.episodeId),
      ])
      .sort(([leftId], [rightId]) => {
        const left = String(leftId);
        const right = String(rightId);
        return left < right ? -1 : left > right ? 1 : 0;
      }),
  );
}

export function buildPodcastPlaylistCoverMap(
  playlists: PodcastPlaylist[],
  batchItems: PodcastPlaylistCoverBatchItem[],
  resolveUrl?: PodcastArtworkUrlResolver,
): Record<string, string[]> {
  const itemByEpisodeId = new Map(
    batchItems.map((item) => [item.episode.id, item]),
  );

  return Object.fromEntries(
    playlists.map((playlist) => {
      const seenUrls = new Set<string>();
      const coverUrls: string[] = [];

      for (const playlistItem of playlist.items.slice(
        0,
        COVER_CANDIDATE_LIMIT,
      )) {
        const batchItem = itemByEpisodeId.get(playlistItem.episodeId);
        const coverUrl = resolvePodcastEpisodeArtworkImageUrl(
          batchItem?.episode,
          batchItem?.feed,
          resolveUrl,
        );
        if (!coverUrl || seenUrls.has(coverUrl)) continue;

        seenUrls.add(coverUrl);
        coverUrls.push(coverUrl);
        if (coverUrls.length === COVER_DISPLAY_LIMIT) break;
      }

      return [playlist.id, coverUrls];
    }),
  );
}

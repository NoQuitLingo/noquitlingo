import type { AudioMetadata } from "expo-audio";
import type { PodcastEpisode } from "@noquitlingo/api";

import { resolvePodcastArtworkDescriptor } from "../features/podcast/podcastArtworkMetadata";
import {
  migrateLegacyStorageKey,
  resolveScopedPersistenceKey,
} from "../lib/persistenceScope";

const DEFAULT_PODCAST_ARTIST = "NoQuitLingo Podcast";

type PodcastEpisodeMetadata = PodcastEpisode & {
  author?: string | null;
  artwork?: {
    image_url?: string | null;
    thumbnail_url?: string | null;
  } | null;
  cover?: {
    image_url?: string | null;
    thumbnail_url?: string | null;
  } | null;
  feed?: {
    artwork?: {
      image_url?: string | null;
      thumbnail_url?: string | null;
    } | null;
    cover?: {
      image_url?: string | null;
      thumbnail_url?: string | null;
    } | null;
    image_url?: string | null;
    thumbnail_url?: string | null;
    title?: string | null;
  } | null;
  feed_title?: string | null;
  podcast_title?: string | null;
};

export function normalizePlaybackRate(rate: number) {
  if (!Number.isFinite(rate)) return 1;
  return Math.min(2, Math.max(0.5, rate));
}

export function getStoredPositionSeconds(positionMillis: number) {
  return Number.isFinite(positionMillis) && positionMillis > 0
    ? positionMillis / 1000
    : undefined;
}

export function getDurationMillis(durationSeconds: unknown) {
  const seconds = Number(durationSeconds ?? 0);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;
}

export function cleanMetadataText(value?: string | null) {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

export function withPodcastChannelTitle(
  episode: PodcastEpisode,
  channelTitle?: string | null,
): PodcastEpisode {
  const richEpisode = episode as PodcastEpisodeMetadata;
  if (cleanMetadataText(richEpisode.feed_title)) {
    return episode;
  }

  const normalizedChannelTitle = cleanMetadataText(channelTitle);
  return normalizedChannelTitle
    ? { ...episode, feed_title: normalizedChannelTitle }
    : episode;
}

export function normalizeLockScreenArtworkUrl(value?: string | null) {
  const trimmed = value?.trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) {
    return undefined;
  }
  return trimmed;
}

function getPositiveFiniteSeconds(value: unknown) {
  const seconds = Number(value ?? 0);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
}

export function buildPodcastMetadataFingerprint(episode: PodcastEpisode) {
  const richEpisode = episode as PodcastEpisodeMetadata;
  const artwork = resolvePodcastArtworkDescriptor(episode);
  return JSON.stringify([
    cleanMetadataText(richEpisode.title) || "",
    cleanMetadataText(richEpisode.feed_title) || "",
    cleanMetadataText(richEpisode.podcast_title) || "",
    cleanMetadataText(richEpisode.feed?.title) || "",
    cleanMetadataText(richEpisode.author) || "",
    artwork.primaryUrl || "",
    ...artwork.displayUrls,
  ]);
}

export function buildLockScreenMetadata(
  episode: PodcastEpisode,
): AudioMetadata {
  const richEpisode = episode as PodcastEpisodeMetadata;
  const artworkUrl = resolvePodcastArtworkDescriptor(episode).primaryUrl;
  const metadata: AudioMetadata = {
    albumTitle: "Podcast",
    artist:
      cleanMetadataText(richEpisode.feed_title) ||
      cleanMetadataText(richEpisode.podcast_title) ||
      cleanMetadataText(richEpisode.feed?.title) ||
      cleanMetadataText(richEpisode.author) ||
      DEFAULT_PODCAST_ARTIST,
    title: cleanMetadataText(richEpisode.title) || "Podcast Episode",
  };

  if (artworkUrl) {
    metadata.artworkUrl = artworkUrl;
  }

  return metadata;
}

export function buildMedia3PodcastMetadata(episode: PodcastEpisode) {
  const richEpisode = episode as PodcastEpisodeMetadata;
  return {
    artist:
      cleanMetadataText(richEpisode.feed_title) ||
      cleanMetadataText(richEpisode.podcast_title) ||
      cleanMetadataText(richEpisode.feed?.title) ||
      cleanMetadataText(richEpisode.author) ||
      DEFAULT_PODCAST_ARTIST,
    artworkUrl: resolvePodcastArtworkDescriptor(episode).primaryUrl,
    durationSeconds: getPositiveFiniteSeconds(episode.duration_seconds),
    title: cleanMetadataText(richEpisode.title) || "Podcast Episode",
  };
}

export async function getPodcastPositionStorageKey(episodeId: number) {
  const legacyKey = `podcast_position_${episodeId}`;
  const scopedKey = await resolveScopedPersistenceKey(
    "mobile:podcast:position",
    episodeId,
  );
  await migrateLegacyStorageKey(scopedKey, legacyKey);
  return scopedKey;
}

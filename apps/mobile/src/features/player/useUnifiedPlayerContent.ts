import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { audiobookApi, podcastApi } from "@lumoralingo/api";
import { useDownloadStore } from "@lumoralingo/store";

import { getScopedPodcastDownload } from "../podcast/downloadScope";
import type { SegmentItem, UnifiedSourceType } from "./unifiedPlayerTypes";
import { resolveUnifiedPlayerArtworkUrl } from "./unifiedPlayerArtworkUrl";
import { resolveUnifiedPlayerPlaybackUrl } from "./unifiedPlayerPlaybackUrl";

type UseUnifiedPlayerContentOptions = {
  sourceType?: string | null;
  contentId?: string | null;
  subtitleOffsetSeconds: number;
  podcastScopeKey: string | null;
};

export function buildPodcastPlayerQueryKey(
  podcastScopeKey: string | null,
  contentId?: string | null,
) {
  return [
    "mobile-unified-player",
    "podcast",
    podcastScopeKey,
    contentId,
  ] as const;
}

export function isPodcastPlayerScopePending(
  sourceType: UnifiedSourceType | null,
  podcastScopeKey: string | null,
) {
  return sourceType === "podcast" && podcastScopeKey === null;
}

export function useUnifiedPlayerContent({
  sourceType,
  contentId,
  subtitleOffsetSeconds,
  podcastScopeKey,
}: UseUnifiedPlayerContentOptions) {
  const downloadMap = useDownloadStore((state) => state.downloads);
  const normalizedSourceType =
    sourceType === "podcast" || sourceType === "audiobook"
      ? (sourceType as UnifiedSourceType)
      : null;

  const podcastQuery = useQuery({
    queryKey: buildPodcastPlayerQueryKey(podcastScopeKey, contentId),
    queryFn: ({ signal }) =>
      podcastApi.getPlayerContent(Number(contentId), { signal }),
    enabled:
      normalizedSourceType === "podcast" &&
      podcastScopeKey !== null &&
      Number.isFinite(Number(contentId)) &&
      Number(contentId) > 0,
  });

  const audiobookQuery = useQuery({
    queryKey: ["mobile-unified-player", "audiobook", contentId],
    queryFn: () => audiobookApi.getBook(contentId || "", 0),
    enabled: normalizedSourceType === "audiobook" && Boolean(contentId),
  });

  const segments = useMemo<SegmentItem[]>(() => {
    if (normalizedSourceType === "podcast") {
      const items = podcastQuery.data?.blocks || [];
      return items
        .filter(
          (block) =>
            typeof block.start_time === "number" &&
            typeof block.end_time === "number" &&
            typeof block.text === "string" &&
            block.text.trim().length > 0,
        )
        .map((block, index) => ({
          id: `podcast-${index}`,
          text: block.text,
          startTime: block.start_time,
          endTime: block.end_time,
          segmentIndex: index,
        }));
    }

    const items = audiobookQuery.data?.blocks || [];
    return items
      .filter(
        (block) =>
          block.type === "audio_segment" &&
          typeof block.start_time === "number" &&
          typeof block.end_time === "number",
      )
      .map((block, index) => ({
        id: `audiobook-${index}`,
        text: block.text || block.sentences?.join(" ") || "",
        startTime: block.start_time as number,
        endTime: block.end_time as number,
        segmentIndex: index,
      }))
      .filter((item) => item.text.trim().length > 0);
  }, [
    audiobookQuery.data?.blocks,
    normalizedSourceType,
    podcastQuery.data?.blocks,
  ]);

  const adjustedSegments = useMemo(() => {
    if (subtitleOffsetSeconds === 0) {
      return segments;
    }
    return segments.map((segment) => {
      const nextStart = Math.max(0, segment.startTime + subtitleOffsetSeconds);
      const nextEnd = Math.max(
        nextStart + 0.1,
        segment.endTime + subtitleOffsetSeconds,
      );
      return {
        ...segment,
        startTime: nextStart,
        endTime: nextEnd,
      };
    });
  }, [segments, subtitleOffsetSeconds]);

  const downloadedPodcastAudioPath = useMemo(() => {
    if (
      normalizedSourceType !== "podcast" ||
      !contentId ||
      podcastScopeKey === null
    ) {
      return null;
    }
    const episodeId = Number(contentId);
    if (!Number.isFinite(episodeId) || episodeId <= 0) return null;
    return (
      getScopedPodcastDownload(downloadMap, episodeId, podcastScopeKey)
        ?.localPath || null
    );
  }, [contentId, downloadMap, normalizedSourceType, podcastScopeKey]);

  const playbackUrl = useMemo(() => {
    if (!normalizedSourceType || !contentId) return null;

    return resolveUnifiedPlayerPlaybackUrl({
      sourceType: normalizedSourceType,
      contentId,
      serverAudioUrl:
        normalizedSourceType === "podcast"
          ? podcastQuery.data?.audio_url
          : audiobookQuery.data?.audio_url,
      downloadedAudioPath: downloadedPodcastAudioPath,
      podcastDownloadScopeReady:
        normalizedSourceType !== "podcast" || podcastScopeKey !== null,
    });
  }, [
    audiobookQuery.data?.audio_url,
    contentId,
    downloadedPodcastAudioPath,
    normalizedSourceType,
    podcastScopeKey,
    podcastQuery.data?.audio_url,
  ]);

  const artworkUrl = useMemo(() => {
    if (!normalizedSourceType) return null;
    return resolveUnifiedPlayerArtworkUrl({
      sourceType: normalizedSourceType,
      contentId,
    });
  }, [contentId, normalizedSourceType]);

  const activeQuery =
    normalizedSourceType === "podcast"
      ? podcastQuery
      : normalizedSourceType === "audiobook"
        ? audiobookQuery
        : null;

  return {
    normalizedSourceType,
    loading:
      isPodcastPlayerScopePending(normalizedSourceType, podcastScopeKey) ||
      (activeQuery?.isLoading ?? false),
    error: activeQuery?.error ?? null,
    retry: () => activeQuery?.refetch(),
    title:
      normalizedSourceType === "podcast"
        ? podcastQuery.data?.title
        : audiobookQuery.data?.title,
    segments,
    adjustedSegments,
    playbackUrl,
    downloadedPodcastAudioPath,
    artworkUrl,
  };
}

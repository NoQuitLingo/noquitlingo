import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { audiobookApi, podcastApi } from "@lumoralingo/api";

import { getApiBaseUrl } from "../../lib/platform-init";
import type { SegmentItem, UnifiedSourceType } from "./unifiedPlayerTypes";
import { normalizeAudioUrl } from "./unifiedPlayerUtils";

type UseUnifiedPlayerContentOptions = {
  sourceType?: string | null;
  contentId?: string | null;
  subtitleOffsetSeconds: number;
};

export function useUnifiedPlayerContent({
  sourceType,
  contentId,
  subtitleOffsetSeconds,
}: UseUnifiedPlayerContentOptions) {
  const normalizedSourceType =
    sourceType === "podcast" || sourceType === "audiobook"
      ? (sourceType as UnifiedSourceType)
      : null;

  const podcastQuery = useQuery({
    queryKey: ["mobile-unified-player", "podcast", contentId],
    queryFn: () => podcastApi.getPlayerContent(Number(contentId)),
    enabled:
      normalizedSourceType === "podcast" &&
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

  const playbackUrl = useMemo(() => {
    if (!normalizedSourceType || !contentId) return null;
    if (normalizedSourceType === "podcast") {
      return normalizeAudioUrl(podcastQuery.data?.audio_url);
    }

    const normalized = normalizeAudioUrl(audiobookQuery.data?.audio_url);
    if (normalized) return normalized;
    return `${getApiBaseUrl()}/api/content/audiobook/${encodeURIComponent(contentId)}/audio?track=0`;
  }, [
    audiobookQuery.data?.audio_url,
    contentId,
    normalizedSourceType,
    podcastQuery.data?.audio_url,
  ]);

  const activeQuery =
    normalizedSourceType === "podcast"
      ? podcastQuery
      : normalizedSourceType === "audiobook"
        ? audiobookQuery
        : null;

  return {
    normalizedSourceType,
    loading: activeQuery?.isLoading ?? false,
    error: activeQuery?.error ?? null,
    title:
      normalizedSourceType === "podcast"
        ? podcastQuery.data?.title
        : audiobookQuery.data?.title,
    segments,
    adjustedSegments,
    playbackUrl,
  };
}

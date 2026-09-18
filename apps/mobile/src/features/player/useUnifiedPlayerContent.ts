import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  audiobookApi,
  authFetch,
  podcastApi,
  runWithRequestDeadline,
} from "@lumoralingo/api";
import {
  useClientReadQuery,
  useAudiobookSubtitleUpdates,
  usePodcastSubtitleUpdates,
} from "@lumoralingo/shared";
import {
  cacheReadErrorForStatus,
  playerCoreResource,
} from "@lumoralingo/shared/client-cache";
import { useI18n } from "@lumoralingo/i18n/react";
import { message } from "@lumoralingo/i18n";
import { useDownloadStore } from "@lumoralingo/store";

import { getScopedPodcastDownload } from "../podcast/downloadScope";
import type { SegmentItem, UnifiedSourceType } from "./unifiedPlayerTypes";
import { resolveUnifiedPlayerArtworkUrl } from "./unifiedPlayerArtworkUrl";
import { resolveUnifiedPlayerPlaybackUrl } from "./unifiedPlayerPlaybackUrl";
import { getMobileClientCache } from "../../lib/mobileClientCache";

type MobilePlayerPlaybackAccess = {
  audio_url?: string | null;
};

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
  const cache = getMobileClientCache();
  const scope = useSyncExternalStore(
    useCallback((listener) => cache.subscribe(listener), [cache]),
    () => cache.getScope(),
    () => null,
  );
  const { locale } = useI18n();
  const normalizedSourceType =
    sourceType === "podcast" || sourceType === "audiobook"
      ? (sourceType as UnifiedSourceType)
      : null;

  const validId = Boolean(
    contentId &&
    (normalizedSourceType !== "podcast" ||
      (/^[1-9]\d*$/.test(contentId) &&
        Number.isSafeInteger(Number(contentId)))),
  );
  const coreQuery = useClientReadQuery({
    cache,
    resource: playerCoreResource(authFetch, {
      sourceType: normalizedSourceType ?? "podcast",
      contentId: validId ? contentId! : "1",
      locale,
    }),
    queryKey: ["mobile-unified-player", normalizedSourceType, contentId],
    enabled: Boolean(
      normalizedSourceType &&
      validId &&
      (normalizedSourceType !== "podcast" || podcastScopeKey !== null),
    ),
  });
  const subtitleUpdates = useAudiobookSubtitleUpdates({
    cache,
    request: authFetch,
    bookId: contentId,
    currentRevision: coreQuery.data
      ? (coreQuery.data.metadata.subtitle_revision ?? "unknown")
      : undefined,
    refreshCore: coreQuery.refetch,
    isCoreRefreshing: coreQuery.isFetching,
    enabled: normalizedSourceType === "audiobook" && validId,
  });
  const podcastUpdates = usePodcastSubtitleUpdates({
    cache,
    request: authFetch,
    episodeId:
      normalizedSourceType === "podcast" && validId
        ? Number(contentId)
        : undefined,
    currentRevision: coreQuery.data
      ? String(coreQuery.data.metadata.transcript_revision ?? "unknown")
      : coreQuery.error
        ? "missing"
        : undefined,
    refreshCore: coreQuery.refetch,
    isCoreRefreshing: coreQuery.isFetching,
    enabled:
      normalizedSourceType === "podcast" && validId && podcastScopeKey !== null,
  });

  const segments = useMemo<SegmentItem[]>(() => {
    if (normalizedSourceType === "podcast") {
      const items = coreQuery.data?.blocks || [];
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

    const items = coreQuery.data?.blocks || [];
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
  }, [coreQuery.data?.blocks, normalizedSourceType]);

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

  // This Query is live-only, independently scoped and never persisted with
  // transcripts. Explicit podcast downloads do not wait for fresh media URLs.
  const playbackQuery = useQuery<MobilePlayerPlaybackAccess>({
    queryKey:
      normalizedSourceType === "audiobook"
        ? ["mobile-unified-player", "audiobook", scope, contentId, "playback"]
        : [
            ...buildPodcastPlayerQueryKey(podcastScopeKey, contentId),
            "playback",
            scope,
          ],
    queryFn: ({ signal }) =>
      runWithRequestDeadline<MobilePlayerPlaybackAccess>(
        async (signal) => {
          if (normalizedSourceType === "audiobook") {
            return audiobookApi.getMediaAccess(contentId || "", 0, { signal });
          }
          return podcastApi.getEpisode(Number(contentId), { signal });
        },
        15_000,
        signal,
      ),
    enabled: Boolean(
      scope &&
      validId &&
      ((normalizedSourceType === "audiobook" && contentId) ||
        (normalizedSourceType === "podcast" &&
          podcastScopeKey &&
          !downloadedPodcastAudioPath)),
    ),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const playbackStatus = (playbackQuery.error as { status?: number } | null)
    ?.status;
  const playbackDenied = Boolean(
    playbackStatus && [401, 403, 404, 410].includes(playbackStatus),
  );
  useEffect(() => {
    if (!scope || !playbackDenied || !playbackStatus) return;
    const reason = cacheReadErrorForStatus(playbackStatus).code as
      "unauthorized" | "forbidden" | "not-found";
    void cache.invalidateScope(scope, ["player-core"], reason);
  }, [cache, scope, playbackDenied, playbackStatus]);

  const playbackUrl = useMemo(() => {
    if (
      !normalizedSourceType ||
      !contentId ||
      !scope ||
      !coreQuery.data ||
      playbackDenied ||
      (normalizedSourceType === "audiobook" && !playbackQuery.data)
    )
      return null;

    return resolveUnifiedPlayerPlaybackUrl({
      sourceType: normalizedSourceType,
      contentId,
      serverAudioUrl: playbackQuery.data?.audio_url,
      downloadedAudioPath: downloadedPodcastAudioPath,
      podcastDownloadScopeReady:
        normalizedSourceType !== "podcast" || podcastScopeKey !== null,
    });
  }, [
    coreQuery.data,
    scope,
    playbackDenied,
    contentId,
    downloadedPodcastAudioPath,
    normalizedSourceType,
    podcastScopeKey,
    playbackQuery.data?.audio_url,
  ]);

  const artworkUrl = useMemo(() => {
    if (!normalizedSourceType) return null;
    return resolveUnifiedPlayerArtworkUrl({
      sourceType: normalizedSourceType,
      contentId,
    });
  }, [contentId, normalizedSourceType]);

  return {
    normalizedSourceType,
    loading:
      isPodcastPlayerScopePending(normalizedSourceType, podcastScopeKey) ||
      (coreQuery.isLoading && !playbackDenied) ||
      (normalizedSourceType === "audiobook" &&
        Boolean(coreQuery.data) &&
        playbackQuery.isLoading),
    error: playbackDenied
      ? playbackQuery.error
      : coreQuery.data
        ? null
        : coreQuery.error,
    restrictionError:
      coreQuery.data && playbackQuery.error && !playbackUrl
        ? message("player:errors.audioUnavailableMessage")
        : null,
    refreshError:
      coreQuery.data &&
      (coreQuery.error ||
        playbackQuery.error ||
        subtitleUpdates.data.error ||
        podcastUpdates.data.error)
        ? message(
            playbackQuery.error && !downloadedPodcastAudioPath
              ? "player:errors.audioUnavailableMessage"
              : "player:errors.refreshContentMessage",
          )
        : null,
    retry: () =>
      Promise.all([
        coreQuery.refetch(),
        ...(normalizedSourceType === "audiobook"
          ? [subtitleUpdates.actions.retry()]
          : []),
        ...(normalizedSourceType === "podcast"
          ? [podcastUpdates.actions.retry()]
          : []),
        ...((normalizedSourceType === "audiobook" ||
          (normalizedSourceType === "podcast" &&
            !downloadedPodcastAudioPath)) &&
        playbackQuery.error
          ? [playbackQuery.refetch()]
          : []),
      ]),
    title: coreQuery.data?.title,
    segments,
    adjustedSegments,
    playbackUrl,
    downloadedPodcastAudioPath,
    artworkUrl,
  };
}

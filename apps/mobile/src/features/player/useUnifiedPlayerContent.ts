import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  audiobookApi,
  authFetch,
  podcastApi,
  runWithRequestDeadline,
  type AudiobookBook,
} from "@lumoralingo/api";
import {
  useClientReadQuery,
  useAudiobookSubtitleUpdates,
  useAudiobookTranscriptChoices,
  useCacheAdmission,
  usePodcastSubtitleUpdates,
} from "@lumoralingo/shared";
import {
  cacheReadErrorForStatus,
  playerCoreResource,
} from "@lumoralingo/shared/client-cache";
import { useI18n } from "@lumoralingo/i18n/react";
import { message } from "@lumoralingo/i18n";
import {
  rememberActiveAudio,
  retryActiveAudioPreparation,
  audiobookTranscriptResource,
} from "@lumoralingo/shared/local-data";
import { useDownloadStore } from "@lumoralingo/store";

import { getScopedPodcastDownload } from "../podcast/downloadScope";
import type { SegmentItem, UnifiedSourceType } from "./unifiedPlayerTypes";
import { resolveUnifiedPlayerArtworkUrl } from "./unifiedPlayerArtworkUrl";
import { resolveUnifiedPlayerPlaybackUrl } from "./unifiedPlayerPlaybackUrl";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { resolveAssetUrl } from "../../utils/navHelpers";
import {
  audiobookDownloadService,
  subscribeMobileAudiobookDownloads,
} from "../../services/AudiobookDownloadService";
import { audiobookProgressService } from "../../services/AudiobookProgressService";
import {
  captureMobileAudiobookTaskOwnerScope,
  registerMobileAudiobookTranscriptionTask,
} from "../../services/AudiobookBackgroundTaskService";

type MobilePlayerPlaybackAccess = {
  audio_url?: string | null;
};

function offlineAudiobookBook(
  bookId: string,
  records: Awaited<ReturnType<typeof audiobookDownloadService.list>>,
): AudiobookBook | null {
  const matching = records
    .filter((record) => record.parentId === bookId)
    .sort((left, right) => left.chapterIndex - right.chapterIndex);
  if (matching.length === 0) return null;
  const first = matching[0];
  return {
    id: bookId,
    source_kind: "rss",
    title: first.parentTitle,
    author: first.creator,
    description: null,
    cover_image_url: first.artworkStorageRef,
    language: first.language,
    provenance_label: "RSS",
    subscribed: first.subscribed,
    feed_id: null,
    chapters: matching.map((record, displayOrder) => ({
      track_index: record.chapterIndex,
      track_id: record.resourceId,
      display_order: displayOrder,
      title: record.title,
      duration_seconds: 0,
      start_time_seconds: 0,
      end_time_seconds: null,
      published_at: null,
      availability: "available",
      file_size_bytes: record.byteSize,
      mime_type: record.contentType,
      media_revision: record.mediaRevision,
      transcript_status: record.transcript ? "ready" : "missing",
      transcript_job_id: null,
      transcript_error_code: null,
      transcript_retryable: true,
      progress: null,
    })),
  };
}

type UseUnifiedPlayerContentOptions = {
  sourceType?: string | null;
  contentId?: string | null;
  subtitleOffsetSeconds: number;
  podcastScopeKey: string | null;
  audiobookTrackIndex?: number;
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
  audiobookTrackIndex = 0,
}: UseUnifiedPlayerContentOptions) {
  const downloadMap = useDownloadStore((state) => state.downloads);
  const cache = getMobileClientCache();
  const admission = useCacheAdmission(cache);
  const { scope, epoch } = admission;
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
  const isRssAudiobook = Boolean(
    normalizedSourceType === "audiobook" && contentId?.startsWith("rss-"),
  );
  const [downloadGeneration, setDownloadGeneration] = useState(0);
  useEffect(
    () =>
      subscribeMobileAudiobookDownloads(() => {
        setDownloadGeneration((value) => value + 1);
      }),
    [],
  );
  const audiobookDownloadsQuery = useQuery({
    queryKey: [
      "mobile-unified-player",
      "audiobook-downloads",
      scope,
      epoch,
      contentId,
      downloadGeneration,
    ],
    queryFn: () => audiobookDownloadService.list(),
    networkMode: "always",
    enabled: Boolean(validId && isRssAudiobook),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const offlineBook = useMemo(
    () =>
      contentId
        ? offlineAudiobookBook(contentId, audiobookDownloadsQuery.data ?? [])
        : null,
    [audiobookDownloadsQuery.data, contentId],
  );
  const coreQuery = useClientReadQuery({
    cache,
    resource: playerCoreResource(authFetch, {
      sourceType: normalizedSourceType ?? "podcast",
      contentId: validId ? contentId! : "1",
      locale,
      trackIndex:
        normalizedSourceType === "audiobook" ? audiobookTrackIndex : 0,
    }),
    queryKey:
      normalizedSourceType === "audiobook"
        ? [
            "mobile-unified-player",
            normalizedSourceType,
            contentId,
            audiobookTrackIndex,
          ]
        : ["mobile-unified-player", normalizedSourceType, contentId],
    enabled: Boolean(
      normalizedSourceType &&
      validId &&
      !isRssAudiobook &&
      (normalizedSourceType !== "podcast" || podcastScopeKey !== null),
    ),
  });
  const rssBookQuery = useQuery({
    queryKey: ["mobile-unified-player", "rss-book", scope, epoch, contentId],
    networkMode: "always",
    queryFn: ({ signal }) =>
      runWithRequestDeadline(
        (signal) => audiobookApi.getBookDetails(contentId || "", { signal }),
        15_000,
        signal,
      ),
    enabled: Boolean(scope && validId && isRssAudiobook),
    staleTime: 60_000,
    gcTime: 0,
    retry: false,
  });
  const rssBook = rssBookQuery.data ?? offlineBook;
  const rssChapter = useMemo(
    () =>
      rssBook?.chapters.find(
        (chapter) => chapter.track_index === audiobookTrackIndex,
      ) ??
      rssBook?.chapters.find((chapter) => chapter.availability === "available"),
    [audiobookTrackIndex, rssBook?.chapters],
  );
  const offlineChapter = useMemo(
    () =>
      (audiobookDownloadsQuery.data ?? []).find(
        (record) =>
          record.parentId === contentId &&
          record.resourceId === rssChapter?.track_id,
      ) ?? null,
    [audiobookDownloadsQuery.data, contentId, rssChapter?.track_id],
  );
  const rssTranscriptQuery = useClientReadQuery({
    cache,
    resource: audiobookTranscriptResource(
      authFetch,
      contentId || "pending",
      rssChapter?.track_id || "pending",
    ),
    queryKey: [
      "mobile-unified-player",
      "rss-transcript",
      scope,
      epoch,
      contentId,
      rssChapter?.track_id,
    ],
    enabled: Boolean(scope && validId && isRssAudiobook && rssChapter),
  });
  const rssTranscriptStatus = rssTranscriptQuery.data?.status;
  const refreshRssTranscript = rssTranscriptQuery.refetch;
  useEffect(() => {
    if (
      !scope ||
      !isRssAudiobook ||
      !["queued", "generating"].includes(rssTranscriptStatus ?? "")
    )
      return;
    const timer = setTimeout(() => {
      void refreshRssTranscript();
    }, 3000);
    return () => clearTimeout(timer);
  }, [
    scope,
    epoch,
    isRssAudiobook,
    rssTranscriptStatus,
    rssTranscriptQuery.dataUpdatedAt,
    refreshRssTranscript,
  ]);
  const rssCoreData = useMemo(() => {
    const book = rssBook;
    const chapter = rssChapter;
    const remoteTranscript = rssTranscriptQuery.data;
    const matchingRemoteTranscript =
      !offlineChapter ||
      (remoteTranscript?.status === "ready" &&
        remoteTranscript.source_revision === offlineChapter.sourceRevision)
        ? remoteTranscript
        : null;
    const transcript =
      matchingRemoteTranscript ??
      (offlineChapter?.transcript
        ? {
            status: "ready" as const,
            source_revision: offlineChapter.sourceRevision ?? null,
            transcript_revision: offlineChapter.transcriptRevision,
            segments: offlineChapter.transcript.map((segment) => ({
              start_time: segment.startTime,
              end_time: segment.endTime,
              text: segment.text,
            })),
          }
        : null);
    if (!book || !chapter || !transcript) return undefined;
    return {
      id: `audiobook:${book.id}:${chapter.track_index}`,
      source_type: "audiobook" as const,
      title: book.title,
      language: book.language ?? undefined,
      blocks: transcript.segments.map((segment, index) => ({
        type: "audio_segment",
        block_id: `${chapter.track_id}:${index}`,
        anchor_id: `${chapter.track_id}:${index}`,
        text: segment.text,
        sentences: [segment.text],
        start_time: segment.start_time,
        end_time: segment.end_time,
      })),
      metadata: {
        book_id: book.id,
        track_id: chapter.track_id,
        track_index: chapter.track_index,
        media_revision:
          offlineChapter?.mediaRevision ?? transcript.source_revision,
        source_revision: transcript.source_revision,
        managed: false,
        subtitle_revision: transcript.transcript_revision ?? "missing",
        transcript_status: transcript.status,
        track_count: book.chapters.length,
        tracks: book.chapters.map((candidate) => ({
          index: candidate.track_index,
          track_id: candidate.track_id,
          title: candidate.title,
          availability: candidate.availability,
        })),
      },
    };
  }, [offlineChapter, rssBook, rssChapter, rssTranscriptQuery.data]);
  const coreData = isRssAudiobook ? rssCoreData : coreQuery.data;
  const hasSavedCore = Boolean(coreData);
  useEffect(() => {
    if (
      !scope ||
      !validId ||
      !normalizedSourceType ||
      !contentId ||
      !hasSavedCore
    )
      return;
    void rememberActiveAudio(cache, {
      sourceType: normalizedSourceType,
      contentId,
      trackIndex: audiobookTrackIndex,
      locale,
    }).catch(() => undefined);
  }, [
    cache,
    scope,
    epoch,
    validId,
    normalizedSourceType,
    contentId,
    audiobookTrackIndex,
    hasSavedCore,
    locale,
  ]);
  const audiobookProgressQuery = useQuery({
    queryKey: [
      "mobile-unified-player",
      "audiobook-progress",
      scope,
      epoch,
      contentId,
    ],
    networkMode: "always",
    queryFn: ({ signal }) =>
      audiobookProgressService.load({
        bookId: contentId || "",
        origin: "remote",
        signal,
      }),
    enabled: Boolean(
      scope && validId && normalizedSourceType === "audiobook" && contentId,
    ),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const subtitleUpdates = useAudiobookSubtitleUpdates({
    cache,
    request: authFetch,
    bookId: contentId,
    track: normalizedSourceType === "audiobook" ? audiobookTrackIndex : 0,
    currentRevision: coreData
      ? (coreData.metadata.subtitle_revision ?? "unknown")
      : undefined,
    refreshCore: coreQuery.refetch,
    isCoreRefreshing: coreQuery.isFetching,
    enabled: normalizedSourceType === "audiobook" && validId && !isRssAudiobook,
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
      const items = coreData?.blocks || [];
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

    const items = coreData?.blocks || [];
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
  }, [coreData?.blocks, normalizedSourceType]);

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
        ? [
            "mobile-unified-player",
            "audiobook",
            scope,
            epoch,
            contentId,
            audiobookTrackIndex,
            rssChapter?.track_id,
            coreData?.metadata?.source_revision ??
              coreData?.metadata?.media_revision,
            "playback",
          ]
        : [
            ...buildPodcastPlayerQueryKey(podcastScopeKey, contentId),
            "playback",
            scope,
          ],
    queryFn: ({ signal }) =>
      runWithRequestDeadline<MobilePlayerPlaybackAccess>(
        async (signal) => {
          if (normalizedSourceType === "audiobook") {
            if (offlineChapter) {
              return { audio_url: offlineChapter.storageRef };
            }
            return isRssAudiobook && rssChapter
              ? audiobookApi.getTrackMediaAccess(
                  contentId || "",
                  rssChapter.track_id,
                  { signal },
                )
              : audiobookApi.getMediaAccess(
                  contentId || "",
                  audiobookTrackIndex,
                  { signal },
                );
          }
          return podcastApi.getEpisode(Number(contentId), { signal });
        },
        15_000,
        signal,
      ),
    enabled: Boolean(
      validId &&
      ((normalizedSourceType === "audiobook" &&
        contentId &&
        coreData &&
        (Boolean(scope) || Boolean(offlineChapter)) &&
        (!isRssAudiobook || rssChapter?.availability === "available")) ||
        (normalizedSourceType === "podcast" &&
          podcastScopeKey &&
          !downloadedPodcastAudioPath)),
    ),
    networkMode: "always",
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
      (!scope && !offlineChapter) ||
      !coreData ||
      playbackDenied ||
      (normalizedSourceType === "audiobook" &&
        !offlineChapter &&
        (!playbackQuery.data ||
          (Boolean(scope) && audiobookProgressQuery.isLoading)))
    )
      return null;

    return resolveUnifiedPlayerPlaybackUrl({
      sourceType: normalizedSourceType,
      contentId,
      serverAudioUrl:
        offlineChapter?.storageRef ?? playbackQuery.data?.audio_url,
      downloadedAudioPath: downloadedPodcastAudioPath,
      podcastDownloadScopeReady:
        normalizedSourceType !== "podcast" || podcastScopeKey !== null,
    });
  }, [
    coreData,
    scope,
    offlineChapter,
    playbackDenied,
    contentId,
    downloadedPodcastAudioPath,
    normalizedSourceType,
    podcastScopeKey,
    playbackQuery.data?.audio_url,
    audiobookProgressQuery.isLoading,
  ]);

  const artworkUrl = useMemo(() => {
    if (!normalizedSourceType) return null;
    if (isRssAudiobook && rssBook?.cover_image_url) {
      return resolveAssetUrl(rssBook.cover_image_url);
    }
    return resolveUnifiedPlayerArtworkUrl({
      sourceType: normalizedSourceType,
      contentId,
    });
  }, [
    contentId,
    isRssAudiobook,
    normalizedSourceType,
    rssBook?.cover_image_url,
  ]);

  const transcriptChoices = useAudiobookTranscriptChoices({
    cache,
    bookId: contentId,
    trackId:
      typeof coreData?.metadata?.track_id === "string"
        ? coreData.metadata.track_id
        : null,
    sourceRevision:
      typeof coreData?.metadata?.source_revision === "string"
        ? coreData.metadata.source_revision
        : typeof coreData?.metadata?.media_revision === "string"
          ? coreData.metadata.media_revision
          : null,
    enabled:
      normalizedSourceType === "audiobook" &&
      Boolean(coreData) &&
      !offlineChapter &&
      (isRssAudiobook
        ? Boolean(rssBookQuery.data)
        : coreData?.metadata?.managed === true),
    onSelected: async (selection, operation) => {
      if (!operation.isCurrent()) return;
      // Content refetch is independent of playback and progress Query owners.
      // Do not modify retained download snapshots or rebuild healthy audio.
      if (isRssAudiobook) {
        const outcome = await rssTranscriptQuery.refetch();
        if (!operation.isCurrent()) return;
        if (
          outcome.error ||
          outcome.data?.error ||
          outcome.data?.result?.refreshFailed ||
          outcome.data?.result?.data.source_revision !==
            selection.source_revision ||
          outcome.data?.result?.data.transcript_revision !==
            selection.selected.transcript_revision
        )
          throw new Error("transcript_refresh_failed");
        await rssBookQuery.refetch();
      } else {
        const outcome = await coreQuery.refetch();
        if (!operation.isCurrent()) return;
        if (
          outcome.error ||
          outcome.data?.error ||
          outcome.data?.result?.refreshFailed ||
          outcome.data?.result?.data.metadata.subtitle_revision !==
            selection.selected.transcript_revision
        )
          throw new Error("transcript_refresh_failed");
      }
      if (operation.isCurrent() && scope)
        await cache.refreshScope(scope, ["navigation"]);
    },
  });

  const transcribeCurrentAudiobook = useCallback(async () => {
    if (normalizedSourceType !== "audiobook" || !contentId) return;
    if (isRssAudiobook && rssBook && rssChapter) {
      const taskOwnerScope = await captureMobileAudiobookTaskOwnerScope();
      await audiobookApi.transcribeTrack(contentId, rssChapter.track_id, true);
      await registerMobileAudiobookTranscriptionTask(
        taskOwnerScope,
        rssBook,
        rssChapter,
      );
      await rssTranscriptQuery.refetch();
      return;
    }
    await audiobookApi.transcribe(contentId, audiobookTrackIndex, true);
    await subtitleUpdates.actions.retry();
  }, [
    audiobookTrackIndex,
    contentId,
    isRssAudiobook,
    normalizedSourceType,
    rssBook,
    rssChapter,
    rssTranscriptQuery,
    subtitleUpdates.actions,
  ]);

  const retry = async () => {
    if (
      cache.getAdmission() !== admission ||
      !scope ||
      !validId ||
      !contentId ||
      !normalizedSourceType ||
      isPodcastPlayerScopePending(normalizedSourceType, podcastScopeKey)
    )
      return;
    const operations: Promise<unknown>[] = [
      retryActiveAudioPreparation(
        cache,
        {
          sourceType: normalizedSourceType,
          contentId,
          trackIndex: audiobookTrackIndex,
          locale,
        },
        () =>
          isRssAudiobook
            ? Promise.all([
                rssBookQuery.refetch(),
                rssTranscriptQuery.refetch(),
              ])
            : coreQuery.refetch(),
      ),
    ];
    if (normalizedSourceType === "audiobook") {
      operations.push(audiobookProgressQuery.refetch());
      if (!isRssAudiobook) operations.push(subtitleUpdates.actions.retry());
    }
    if (normalizedSourceType === "podcast") {
      operations.push(podcastUpdates.actions.retry());
    }
    if (
      (normalizedSourceType === "audiobook" ||
        (normalizedSourceType === "podcast" && !downloadedPodcastAudioPath)) &&
      playbackQuery.error
    ) {
      operations.push(playbackQuery.refetch());
    }
    await Promise.all(operations);
  };

  return {
    normalizedSourceType,
    loading:
      isPodcastPlayerScopePending(normalizedSourceType, podcastScopeKey) ||
      (isRssAudiobook
        ? (!rssBook &&
            (rssBookQuery.isLoading || audiobookDownloadsQuery.isLoading)) ||
          (!coreData && rssTranscriptQuery.isLoading)
        : coreQuery.isLoading && !playbackDenied) ||
      (normalizedSourceType === "audiobook" &&
        Boolean(coreData) &&
        (playbackQuery.isLoading || audiobookProgressQuery.isLoading)),
    error: playbackDenied
      ? playbackQuery.error
      : coreData
        ? null
        : isRssAudiobook
          ? (rssBookQuery.error ?? rssTranscriptQuery.error)
          : coreQuery.error,
    restrictionError:
      coreData && playbackQuery.error && !playbackUrl
        ? message("player:errors.audioUnavailableTitle")
        : null,
    refreshError:
      coreData &&
      (coreQuery.error ||
        audiobookProgressQuery.error ||
        rssBookQuery.error ||
        rssTranscriptQuery.error ||
        playbackQuery.error ||
        subtitleUpdates.data.error ||
        podcastUpdates.data.error)
        ? message(
            playbackQuery.error && !downloadedPodcastAudioPath
              ? "player:errors.audioUnavailableMessage"
              : "player:errors.refreshContentMessage",
          )
        : null,
    retry,
    title: coreData?.title,
    audiobookBook: rssBook,
    audiobookChapter: rssChapter,
    audiobookTrackId:
      typeof coreData?.metadata?.track_id === "string"
        ? coreData.metadata.track_id
        : null,
    audiobookMediaRevision:
      typeof coreData?.metadata?.media_revision === "string"
        ? coreData.metadata.media_revision
        : null,
    podcastTranscriptRevision:
      normalizedSourceType === "podcast" &&
      typeof coreQuery.data?.metadata?.transcript_revision === "string"
        ? coreQuery.data.metadata.transcript_revision
        : null,
    audiobookTranscriptRevision:
      typeof coreData?.metadata?.subtitle_revision === "string"
        ? coreData.metadata.subtitle_revision
        : null,
    audiobookProgress: audiobookProgressQuery.data,
    transcriptionStatus: isRssAudiobook
      ? (rssTranscriptQuery.data?.status ??
        (offlineChapter?.transcript ? "ready" : undefined))
      : subtitleUpdates.data.status,
    transcribeCurrentAudiobook,
    transcriptChoices,
    segments,
    adjustedSegments,
    playbackUrl,
    // The transcript and the live media grant settle independently.
    playbackAccessPending: !playbackUrl && playbackQuery.isFetching,
    playbackSessionKey: JSON.stringify([
      scope,
      epoch,
      normalizedSourceType,
      contentId,
      audiobookTrackIndex,
      coreData?.metadata?.track_id ?? null,
      coreData?.metadata?.source_revision ??
        coreData?.metadata?.media_revision ??
        null,
    ]),
    downloadedPodcastAudioPath,
    artworkUrl,
  };
}

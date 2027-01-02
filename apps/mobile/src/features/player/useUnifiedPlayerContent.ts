import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { File } from "expo-file-system";
import {
  audiobookApi,
  authFetch,
  runWithRequestDeadline,
  type PodcastEpisode,
} from "@noquitlingo/api";
import {
  createOfflineAudiobookBook,
  useClientReadQuery,
  useAudiobookSubtitleUpdates,
  useAudiobookTranscriptChoices,
  useCacheAdmission,
  usePodcastSubtitleUpdates,
} from "@noquitlingo/shared";
import {
  cacheReadErrorForStatus,
  playerCoreResource,
} from "@noquitlingo/shared/client-cache";
import { useI18n } from "@noquitlingo/i18n/react";
import { message } from "@noquitlingo/i18n";
import {
  resolvePodcastReadEpisode,
  withPodcastPosition,
  rememberActiveAudio,
  retryActiveAudioPreparation,
  audiobookTranscriptResource,
} from "@noquitlingo/shared/local-data";
import { useDownloadStore, useSettingsStore } from "@noquitlingo/store";
import { resolveMobilePodcastPlaybackRelay } from "../../utils/podcastAudioRelay";
import { buildPodcastBackendProxyPlaybackUri } from "../../utils/podcastProxyUrl";

import { readMobilePodcastCursor } from "../podcast/localPodcastPosition";
import { getScopedPodcastDownload } from "../podcast/downloadScope";
import { downloadIntensivePodcast } from "../podcast/intensivePodcastDownload";
import type { SegmentItem, UnifiedSourceType } from "./unifiedPlayerTypes";
import { resolveUnifiedPlayerArtworkUrl } from "./unifiedPlayerArtworkUrl";
import { resolveUnifiedPlayerPlaybackUrl } from "./unifiedPlayerPlaybackUrl";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { mobileStreamingRequest } from "../../lib/mobileStreamingRequest";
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
  podcastEpisode?: PodcastEpisode;
  fresh?: boolean;
};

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
        ? createOfflineAudiobookBook(
            contentId,
            audiobookDownloadsQuery.data ?? [],
          )
        : null,
    [audiobookDownloadsQuery.data, contentId],
  );
  const coreQuery = useClientReadQuery({
    cache,
    resource: playerCoreResource(mobileStreamingRequest, {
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
      ),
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
      mobileStreamingRequest,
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
  const retainedAudioUrl = offlineChapter?.storageRef;
  const remoteTranscript = rssTranscriptQuery.data;
  const matchingRemoteTranscript =
    !offlineChapter ||
    remoteTranscript?.status !== "ready" ||
    (offlineChapter.sourceRevision &&
      remoteTranscript.source_revision === offlineChapter.sourceRevision)
      ? remoteTranscript
      : null;
  const rssCoreData = useMemo(() => {
    const book = rssBook;
    const chapter = rssChapter;
    const transcript =
      (offlineChapter && matchingRemoteTranscript?.status !== "ready"
        ? null
        : matchingRemoteTranscript) ??
      (offlineChapter?.transcript
        ? {
            status: "ready" as const,
            source_revision: offlineChapter.sourceRevision ?? null,
            transcript_revision: offlineChapter.transcriptRevision,
            content_language: offlineChapter.transcriptLanguage,
            segments: offlineChapter.transcript.map((segment) => ({
              start_time: segment.startTime,
              end_time: segment.endTime,
              text: segment.text,
            })),
          }
        : null);
    // A verified local recording is sufficient to start audio even when the
    // optional transcript is missing, inaccessible, or for another revision.
    if (!book || !chapter || (!offlineChapter && !transcript)) return undefined;
    const sourceRevision = offlineChapter
      ? (offlineChapter.sourceRevision ?? null)
      : transcript?.source_revision;
    return {
      id: `audiobook:${book.id}:${chapter.track_index}`,
      source_type: "audiobook" as const,
      title: offlineChapter?.title ?? book.title,
      language: book.language ?? undefined,
      blocks: (transcript?.segments ?? []).map((segment, index) => ({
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
        content_language: transcript?.content_language,
        audio_language: book.language,
        track_id: chapter.track_id,
        track_index: chapter.track_index,
        media_revision: offlineChapter?.mediaRevision ?? sourceRevision,
        source_revision: sourceRevision,
        managed: false,
        subtitle_revision: transcript?.transcript_revision ?? "missing",
        track_count: book.chapters.length,
        tracks: book.chapters.map((candidate) => ({
          index: candidate.track_index,
          track_id: candidate.track_id,
          title: candidate.title,
          availability: candidate.availability,
        })),
      },
    };
  }, [matchingRemoteTranscript, offlineChapter, rssBook, rssChapter]);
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
          timedSpans: "timed_spans" in block ? block.timed_spans : undefined,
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

  const downloadedPodcast = useMemo(() => {
    if (
      normalizedSourceType !== "podcast" ||
      !contentId ||
      podcastScopeKey === null
    ) {
      return undefined;
    }
    const episodeId = Number(contentId);
    if (!Number.isFinite(episodeId) || episodeId <= 0) return undefined;
    return getScopedPodcastDownload(downloadMap, episodeId, podcastScopeKey);
  }, [contentId, downloadMap, normalizedSourceType, podcastScopeKey]);
  const downloadedPodcastAudioPath = useMemo(() => {
    const path = downloadedPodcast?.localPath;
    if (!path) return null;
    // The scoped index can outlive its file. Only probe a new file identity,
    // not every progress update on the download record.
    try {
      return new File(path).exists ? path : null;
    } catch {
      return null;
    }
  }, [downloadedPodcast?.localPath, downloadedPodcast?.downloadedAt]);
  const readPodcastCursor = Boolean(
    normalizedSourceType === "podcast" && validId && scope && podcastScopeKey,
  );
  const cursor = useQuery({
    queryKey: [
      "mobile-unified-player",
      "podcast-cursor",
      scope,
      epoch,
      podcastScopeKey,
      contentId,
    ],
    queryFn: () =>
      readMobilePodcastCursor(podcastScopeKey!, Number(contentId), scope),
    enabled: readPodcastCursor,
    networkMode: "always",
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const cursorPending = readPodcastCursor && cursor.isPending;

  // Saved publisher media can start without a live grant. Automatic download
  // still uses fresh episode metadata and never the saved media address.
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
            epoch,
          ],
    queryFn: ({ signal }) =>
      runWithRequestDeadline<MobilePlayerPlaybackAccess>(
        async (signal) => {
          if (normalizedSourceType === "audiobook") {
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
          if (!scope) throw new Error("Podcast account unavailable");
          const isCurrent = () =>
            !signal.aborted && cache.getAdmission() === admission;
          const { episode, fresh } = await resolvePodcastReadEpisode(
            Number(contentId),
            {
              intent: "play",
              scope,
              signal,
              isCurrent,
              proxyPlaybackEnabled:
                useSettingsStore.getState().podcastProxyPlaybackEnabled,
            },
          );
          const relay = await resolveMobilePodcastPlaybackRelay(isCurrent);
          if (!isCurrent()) throw new Error("Podcast playback retired");
          const audio_url = relay
            ? await buildPodcastBackendProxyPlaybackUri(episode.id)
            : episode.audio_url;
          if (!isCurrent()) throw new Error("Podcast playback retired");
          return { audio_url, podcastEpisode: episode, fresh };
        },
        15_000,
        signal,
      ),
    enabled: Boolean(
      validId &&
      ((normalizedSourceType === "audiobook" &&
        contentId &&
        coreData &&
        Boolean(scope) &&
        !retainedAudioUrl &&
        (!isRssAudiobook || rssChapter?.availability === "available")) ||
        (normalizedSourceType === "podcast" &&
          podcastScopeKey &&
          !downloadedPodcastAudioPath)),
    ),
    networkMode: "always",
    staleTime: 0,
    gcTime: 0,
    // Reconnecting is not a request to reload an already playing episode.
    refetchOnReconnect: normalizedSourceType !== "podcast",
    refetchOnWindowFocus: normalizedSourceType !== "podcast",
    retry: false,
  });
  const playbackStatus = (playbackQuery.error as { status?: number } | null)
    ?.status;
  const playbackDenied = Boolean(
    !retainedAudioUrl &&
    playbackStatus &&
    [401, 403, 404, 410].includes(playbackStatus),
  );
  useEffect(() => {
    if (!scope || !playbackDenied || !playbackStatus) return;
    const reason = cacheReadErrorForStatus(playbackStatus).code as
      "unauthorized" | "forbidden" | "not-found";
    void cache.invalidateScope(scope, ["player-core"], reason);
  }, [cache, scope, playbackDenied, playbackStatus]);

  // A download finishing during playback must not recreate the audio handle
  // or rewind the lesson. The next entry will prefer the saved file.
  const podcastEntry =
    normalizedSourceType === "podcast" && podcastScopeKey && scope
      ? JSON.stringify([scope, epoch, podcastScopeKey, contentId])
      : null;
  const [openedPodcast, setOpenedPodcast] = useState<{
    key: string;
    streaming: boolean;
  } | null>(null);
  const keepCurrentStream =
    openedPodcast?.key === podcastEntry &&
    openedPodcast.streaming &&
    Boolean(playbackQuery.data?.audio_url);
  // A missing URL would otherwise fall back to the book's first track. Keep
  // timed text available, but never hand an HTTP enclosure to either player.
  const insecureAudio = Boolean(
    isRssAudiobook &&
    !retainedAudioUrl &&
    /^http:/i.test(playbackQuery.data?.audio_url?.trimStart() ?? ""),
  );
  const playbackUrl = useMemo(() => {
    if (
      !normalizedSourceType ||
      !contentId ||
      (!scope && !offlineChapter) ||
      !coreData ||
      cursorPending ||
      insecureAudio ||
      playbackDenied ||
      (normalizedSourceType === "audiobook" &&
        ((!retainedAudioUrl && !playbackQuery.data) ||
          (Boolean(scope) && audiobookProgressQuery.isLoading)))
    )
      return null;

    return resolveUnifiedPlayerPlaybackUrl({
      sourceType: normalizedSourceType,
      contentId,
      serverAudioUrl: retainedAudioUrl ?? playbackQuery.data?.audio_url,
      downloadedAudioPath: keepCurrentStream
        ? null
        : downloadedPodcastAudioPath,
      podcastDownloadScopeReady:
        normalizedSourceType !== "podcast" || podcastScopeKey !== null,
    });
  }, [
    coreData,
    scope,
    offlineChapter,
    cursorPending,
    playbackDenied,
    contentId,
    downloadedPodcastAudioPath,
    keepCurrentStream,
    normalizedSourceType,
    podcastScopeKey,
    retainedAudioUrl,
    insecureAudio,
    playbackQuery.data?.audio_url,
    audiobookProgressQuery.isLoading,
  ]);

  useEffect(() => {
    if (
      !podcastEntry ||
      !podcastScopeKey ||
      !playbackUrl ||
      openedPodcast?.key === podcastEntry
    )
      return;
    // Completed transcripts can open straight from a retained feed preview.
    // A playback-only projection is not a download grant.
    const episode = playbackQuery.data?.podcastEpisode;
    if (
      !downloadedPodcastAudioPath &&
      (!episode || !playbackQuery.isFetchedAfterMount)
    )
      return;
    setOpenedPodcast({
      key: podcastEntry,
      streaming: !downloadedPodcastAudioPath,
    });
    if (!downloadedPodcastAudioPath && episode) {
      void downloadIntensivePodcast(
        { ...episode, transcript_status: "completed" },
        podcastScopeKey,
        { refresh: !playbackQuery.data?.fresh },
      );
    }
  }, [
    podcastEntry,
    podcastScopeKey,
    playbackUrl,
    openedPodcast,
    playbackQuery.data?.podcastEpisode,
    playbackQuery.data?.fresh,
    playbackQuery.isFetchedAfterMount,
    downloadedPodcastAudioPath,
  ]);

  const bookCover = coreQuery.data?.metadata?.cover_url;
  const artworkUrl = useMemo(() => {
    if (!normalizedSourceType) return null;
    if (normalizedSourceType === "audiobook") {
      const cover = isRssAudiobook ? rssBook?.cover_image_url : bookCover;
      return typeof cover === "string" ? resolveAssetUrl(cover) : null;
    }
    return resolveUnifiedPlayerArtworkUrl({
      sourceType: normalizedSourceType,
      contentId,
    });
  }, [
    bookCover,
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
      ((normalizedSourceType === "audiobook" && !retainedAudioUrl) ||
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
        ((!retainedAudioUrl && playbackQuery.isLoading) ||
          audiobookProgressQuery.isLoading)),
    error: playbackDenied
      ? playbackQuery.error
      : coreData
        ? null
        : isRssAudiobook
          ? (rssBookQuery.error ?? rssTranscriptQuery.error)
          : coreQuery.error,
    insecureAudio,
    restrictionError: insecureAudio
      ? message("content:audiobook.insecureAudioNotice")
      : coreData && playbackQuery.error && !playbackUrl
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
    trackMetadata: coreData?.metadata,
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
    podcastJobStatus: podcastUpdates.data.status,
    transcriptionStatus: isRssAudiobook
      ? (matchingRemoteTranscript?.status ??
        (offlineChapter
          ? offlineChapter.transcript
            ? "ready"
            : "missing"
          : undefined))
      : subtitleUpdates.data.status,
    transcribeCurrentAudiobook,
    transcriptChoices,
    segments,
    adjustedSegments,
    playbackUrl,
    // The transcript and the live media grant settle independently.
    // The native decoder checks the selected cursor against its actual duration.
    podcastResume: withPodcastPosition(
      playbackQuery.data?.podcastEpisode ?? {},
      cursor.data,
    ),
    playbackAccessPending:
      !playbackUrl && (playbackQuery.isFetching || cursorPending),
    playbackSessionKey: JSON.stringify([
      scope,
      epoch,
      normalizedSourceType,
      contentId,
      audiobookTrackIndex,
      coreData?.metadata?.track_id ?? null,
      offlineChapter?.mediaRevision ??
        coreData?.metadata?.source_revision ??
        coreData?.metadata?.media_revision ??
        null,
      // A re-download can reuse the URI but not the old playable bytes.
      playbackUrl === downloadedPodcastAudioPath
        ? (downloadedPodcast?.downloadedAt ?? null)
        : null,
    ]),
    downloadedPodcastAudioPath,
    podcastCacheScope: normalizedSourceType === "podcast" ? scope : null,
    artworkUrl,
  };
}

import { useCallback, useEffect, useMemo, useState } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import { playerCoreResource } from "@lumoralingo/shared/client-cache";
import {
  useAudiobookSubtitleUpdates,
  useAudiobookTranscriptChoices,
  useCacheAdmission,
  usePodcastSubtitleUpdates,
} from "@lumoralingo/shared";
import {
  audiobookApi,
  authService,
  runWithRequestDeadline,
} from "@lumoralingo/api";
import { authFetch } from "../../api/auth";
import { getContentPlayerBundle } from "../../api/contentPlayer";
import {
  desktopLocalAudiobookSharesActiveBackend,
  tryGetDesktopLocalAudiobookBundle,
} from "../../api/audiobookLocalContent";
import type { AudiobookContentOrigin } from "../../api/audiobook";
import type { ContentBundle } from "../../components/content/types";
import {
  getWebClientCache,
  getWebClientReadQueryClient,
} from "../../lib/webClientCache";
import { useWebClientReadModel } from "../../hooks/useWebClientReadModel";
import { resolveBackendResourceUrl } from "../../utils/mediaUrl";
import {
  getAudiobookOfflinePlaybackUrl,
  listAudiobookDownloads,
  subscribeAudiobookDownloads,
} from "../../utils/audiobookDownloads";
import type { AudioDownloadRecord } from "@lumoralingo/shared";

import {
  rememberActiveAudio,
  retryActiveAudioPreparation,
} from "@lumoralingo/shared/local-data";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";

const INVALID_LINK = new Error("incomplete_content_link");

/** Keep the existing local-content plane ahead of remote cache/transport.
 * Local replies are already on-device and never persist their ephemeral port. */
export function useUnifiedPlayerCore(options: {
  sourceType?: string;
  contentId?: string;
  audiobookTrackIndex: number;
  audiobookOrigin: AudiobookContentOrigin;
  reloadVersion: number;
}) {
  const {
    sourceType,
    contentId,
    audiobookTrackIndex,
    audiobookOrigin,
    reloadVersion,
  } = options;
  const cache = getWebClientCache();
  const admission = useCacheAdmission(cache);
  const { scope, epoch } = admission;
  const { locale } = useI18n();
  const downloadOwnerScope = authService.getSessionScope();
  const [offlineAudiobookRecords, setOfflineAudiobookRecords] = useState<
    AudioDownloadRecord[]
  >([]);
  useEffect(() => {
    let cancelled = false;
    const refresh = () => {
      if (!contentId || sourceType !== "audiobook") {
        setOfflineAudiobookRecords([]);
        return;
      }
      void listAudiobookDownloads(downloadOwnerScope)
        .then((records) => {
          if (!cancelled) {
            setOfflineAudiobookRecords(
              records.filter((record) => record.parentId === contentId),
            );
          }
        })
        .catch(() => {
          if (!cancelled) setOfflineAudiobookRecords([]);
        });
    };
    refresh();
    const unsubscribe = subscribeAudiobookDownloads(refresh);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [contentId, downloadOwnerScope, sourceType]);
  const identity = JSON.stringify([
    scope,
    epoch,
    downloadOwnerScope,
    sourceType,
    contentId,
    audiobookTrackIndex,
    audiobookOrigin,
  ]);
  const supported = sourceType === "audiobook" || sourceType === "podcast";
  const validLink = Boolean(
    sourceType &&
    contentId &&
    Number.isSafeInteger(audiobookTrackIndex) &&
    audiobookTrackIndex >= 0 &&
    (sourceType !== "podcast" ||
      (/^[1-9]\d*$/.test(contentId!) &&
        Number.isSafeInteger(Number(contentId)))),
  );
  const rssAudiobook = Boolean(
    sourceType === "audiobook" && contentId?.startsWith("rss-"),
  );
  const localProbe =
    sourceType === "audiobook" && audiobookOrigin !== "remote" && !rssAudiobook;
  const [local, setLocal] = useState<{
    identity: string;
    bundle?: ContentBundle;
    remote?: boolean;
    error?: unknown;
    sharesActiveBackend?: boolean;
  }>();
  const [localReload, setLocalReload] = useState(0);
  useEffect(() => {
    if (
      !scope ||
      !validLink ||
      !contentId ||
      !sourceType ||
      (supported && !localProbe)
    )
      return;
    const controller = new AbortController();
    setLocal((previous) =>
      previous?.identity === identity ? previous : undefined,
    );
    void (async () => {
      try {
        const params = new URLSearchParams({
          track: String(audiobookTrackIndex),
        });
        const result =
          localProbe && audiobookOrigin === "auto"
            ? await tryGetDesktopLocalAudiobookBundle<ContentBundle>(
                `/api/content/audiobook/${encodeURIComponent(contentId)}?${params}`,
                { signal: controller.signal },
              )
            : ((await getContentPlayerBundle(sourceType, contentId, params, {
                signal: controller.signal,
                audiobookOrigin,
              })) as ContentBundle);
        if (!controller.signal.aborted && cache.getScope() === scope) {
          setLocal({
            identity,
            ...(result ? { bundle: result } : { remote: true }),
          });
          if (result && localProbe) {
            const sharesActiveBackend =
              await desktopLocalAudiobookSharesActiveBackend();
            if (!controller.signal.aborted && cache.getScope() === scope)
              setLocal({ identity, bundle: result, sharesActiveBackend });
          }
        }
      } catch (error) {
        if (!controller.signal.aborted && cache.getScope() === scope)
          setLocal({ identity, error });
      }
    })();
    return () => controller.abort();
  }, [
    cache,
    scope,
    identity,
    contentId,
    sourceType,
    audiobookTrackIndex,
    audiobookOrigin,
    localProbe,
    supported,
    reloadVersion,
    localReload,
    validLink,
  ]);
  const currentLocal = local?.identity === identity ? local : undefined;
  const [rssReload, setRssReload] = useState(0);
  const [rssState, setRssState] = useState<{
    identity: string;
    bundle?: ContentBundle;
    status?: string;
    error?: unknown;
  }>();
  const offlineChapterRecord =
    offlineAudiobookRecords.find(
      (record) => record.chapterIndex === audiobookTrackIndex,
    ) ?? offlineAudiobookRecords[0];
  useEffect(() => {
    if (
      !rssAudiobook ||
      !contentId ||
      !validLink ||
      (!scope && !offlineChapterRecord)
    ) {
      setRssState(undefined);
      return;
    }
    const controller = new AbortController();
    setRssState((previous) =>
      previous?.identity === identity ? previous : { identity },
    );
    void (async () => {
      let hasOfflineBundle = false;
      const localAudioUrl = offlineChapterRecord
        ? await getAudiobookOfflinePlaybackUrl(offlineChapterRecord)
        : null;
      const buildOfflineBundle = (): ContentBundle | null => {
        if (
          !offlineChapterRecord ||
          !localAudioUrl ||
          !offlineChapterRecord.transcript
        ) {
          return null;
        }
        const segments = offlineChapterRecord.transcript;
        return {
          id: `audiobook:${contentId}:${offlineChapterRecord.chapterIndex ?? 0}`,
          source_type: "audiobook",
          title: offlineChapterRecord.parentTitle,
          language: offlineChapterRecord.language ?? undefined,
          audio_url: localAudioUrl,
          thumbnail_url: offlineChapterRecord.artworkStorageRef ?? undefined,
          full_text: segments.map((segment) => segment.text).join(" "),
          blocks: segments.map((segment, index) => ({
            type: "audio_segment",
            block_id: `${offlineChapterRecord.resourceId}:${index}`,
            anchor_id: `${offlineChapterRecord.resourceId}:${index}`,
            text: segment.text,
            sentences: [segment.text],
            start_time: segment.startTime,
            end_time: segment.endTime,
          })),
          metadata: {
            book_id: contentId,
            book_title: offlineChapterRecord.parentTitle,
            author: offlineChapterRecord.creator ?? undefined,
            track_id: offlineChapterRecord.resourceId,
            track_index: offlineChapterRecord.chapterIndex ?? 0,
            media_revision: offlineChapterRecord.mediaRevision,
            subtitle_revision:
              offlineChapterRecord.transcriptRevision ?? "missing",
            transcript_status: "ready",
            track_count:
              offlineChapterRecord.chapterCount ??
              offlineAudiobookRecords.length,
            tracks: offlineAudiobookRecords.map((record) => ({
              index: record.chapterIndex ?? 0,
              track_id: record.resourceId,
              title: record.title,
              availability: "available",
            })),
            capabilities: {
              has_audio: true,
              has_timeline: true,
              has_segments: true,
              supports_highlight: true,
              supports_sentence_study: true,
            },
          },
        };
      };
      const offlineBundle = buildOfflineBundle();
      if (offlineBundle && !controller.signal.aborted) {
        hasOfflineBundle = true;
        setRssState({ identity, bundle: offlineBundle, status: "ready" });
      }
      if (!scope) {
        if (!offlineBundle && !controller.signal.aborted) {
          setRssState({ identity, error: INVALID_LINK });
        }
        return;
      }
      try {
        const book = await audiobookApi.getBookDetails(contentId, {
          signal: controller.signal,
        });
        const available = book.chapters.filter(
          (chapter) => chapter.availability === "available",
        );
        const chapter =
          book.chapters.find(
            (candidate) => candidate.track_index === audiobookTrackIndex,
          ) ?? available[0];
        if (!chapter) throw INVALID_LINK;
        const matchingOffline =
          offlineChapterRecord?.resourceId === chapter.track_id
            ? offlineChapterRecord
            : null;
        const matchingLocalUrl = matchingOffline ? localAudioUrl : null;
        const sourceRevision =
          matchingOffline?.sourceRevision ?? chapter.media_revision;
        let audioUrl = matchingLocalUrl ?? "";
        // Saved text does not wait for a new streaming credential. Media access
        // can enrich this same content identity independently when reachable.
        if (!matchingLocalUrl)
          void audiobookApi
            .getTrackMediaAccess(contentId, chapter.track_id, {
              signal: controller.signal,
            })
            .then((media) => {
              if (
                controller.signal.aborted ||
                cache.getScope() !== scope ||
                media.source_revision !== sourceRevision
              )
                return;
              audioUrl = resolveBackendResourceUrl(media.audio_url, {
                accessTokenFallback: "never",
              });
              setRssState((previous) =>
                previous?.identity === identity && previous.bundle
                  ? {
                      ...previous,
                      bundle: { ...previous.bundle, audio_url: audioUrl },
                    }
                  : previous,
              );
            })
            .catch((error) => {
              if (controller.signal.aborted || cache.getScope() !== scope)
                return;
              setRssState((previous) =>
                previous?.identity === identity
                  ? { ...previous, error }
                  : previous,
              );
            });
        const buildBundle = (
          transcript: Awaited<
            ReturnType<typeof audiobookApi.getTrackTranscript>
          >,
        ): ContentBundle => ({
          id: `audiobook:${contentId}:${chapter.track_index}`,
          source_type: "audiobook",
          title: book.title,
          language: book.language ?? undefined,
          audio_url: audioUrl,
          thumbnail_url:
            matchingOffline?.artworkStorageRef ??
            book.cover_image_url ??
            undefined,
          full_text: transcript.segments
            .map((segment) => segment.text)
            .join(" "),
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
            book_id: contentId,
            book_title: book.title,
            author: book.author ?? undefined,
            track_id: chapter.track_id,
            track_index: chapter.track_index,
            media_revision: matchingOffline?.mediaRevision ?? sourceRevision,
            subtitle_revision: transcript.transcript_revision ?? "missing",
            transcript_status: transcript.status,
            track_count: book.chapters.length,
            tracks: book.chapters.map((candidate) => ({
              index: candidate.track_index,
              track_id: candidate.track_id,
              title: candidate.title,
              availability: candidate.availability,
            })),
            capabilities: {
              has_audio: true,
              has_timeline: true,
              has_segments: transcript.status === "ready",
              supports_highlight: transcript.status === "ready",
              supports_sentence_study: transcript.status === "ready",
            },
          },
        });
        let transcript = await audiobookApi.getTrackTranscript(
          contentId,
          chapter.track_id,
          { signal: controller.signal },
        );
        while (!controller.signal.aborted) {
          if (transcript.source_revision !== sourceRevision) {
            // A refreshed feed must not attach new-recording text to a retained
            // old file. Keep its immutable snapshot, or require source refresh.
            if (!hasOfflineBundle) throw new Error("audiobook_source_changed");
            break;
          }
          if (transcript.status === "ready" || !hasOfflineBundle) {
            if (controller.signal.aborted || cache.getScope() !== scope) break;
            setRssState({
              identity,
              bundle: buildBundle(transcript),
              status: transcript.status,
            });
          }
          if (!["queued", "generating"].includes(transcript.status)) break;
          await new Promise<void>((resolve) =>
            window.setTimeout(resolve, 3000),
          );
          if (controller.signal.aborted) break;
          transcript = await audiobookApi.getTrackTranscript(
            contentId,
            chapter.track_id,
            { signal: controller.signal, refresh: true },
          );
        }
      } catch (error) {
        if (
          !controller.signal.aborted &&
          cache.getScope() === scope &&
          !hasOfflineBundle
        ) {
          setRssState({ identity, error });
        }
      }
    })();
    return () => controller.abort();
  }, [
    audiobookTrackIndex,
    cache,
    contentId,
    identity,
    offlineAudiobookRecords,
    offlineChapterRecord,
    rssAudiobook,
    rssReload,
    scope,
    validLink,
  ]);
  const currentRss = rssState?.identity === identity ? rssState : undefined;
  const remoteEnabled = Boolean(
    scope &&
    validLink &&
    supported &&
    !rssAudiobook &&
    (!localProbe || currentLocal?.remote),
  );
  const resource = playerCoreResource(authFetch, {
    sourceType: sourceType === "audiobook" ? "audiobook" : "podcast",
    contentId: supported && validLink ? contentId! : "1",
    trackIndex: validLink ? audiobookTrackIndex : 0,
    locale,
  });
  const remote = useWebClientReadModel(resource, remoteEnabled);
  const coreBundle = (currentRss?.bundle ??
    currentLocal?.bundle ??
    remote.data.value) as ContentBundle | undefined;
  const usesLocalAudiobookMedia = Boolean(
    sourceType === "audiobook" && localProbe && currentLocal?.bundle,
  );
  const hasCore = Boolean(coreBundle);
  useEffect(() => {
    if (
      !scope ||
      !validLink ||
      !contentId ||
      !hasCore ||
      (sourceType !== "podcast" && sourceType !== "audiobook")
    )
      return;
    void rememberActiveAudio(cache, {
      sourceType,
      contentId,
      trackIndex: audiobookTrackIndex,
      locale,
    }).catch((error) => {
      if (cache.getAdmission() === admission)
        reportWebActionFailure(error, {
          operation: "unified_player.preparation.remember",
          severity: "warning",
        });
    });
  }, [
    admission,
    cache,
    scope,
    identity,
    validLink,
    contentId,
    sourceType,
    audiobookTrackIndex,
    hasCore,
    locale,
  ]);
  const coreMediaRevision =
    coreBundle?.metadata?.source_revision ??
    coreBundle?.metadata?.media_revision;
  const coreAudioFragment =
    typeof coreBundle?.audio_url === "string" &&
    coreBundle.audio_url.includes("#")
      ? `#${coreBundle.audio_url.split("#").slice(1).join("#")}`
      : "";
  const [mediaReload, setMediaReload] = useState(0);
  const [liveAudiobookMedia, setLiveAudiobookMedia] = useState<{
    identity: string;
    audioUrl?: string;
    error?: unknown;
  }>();
  useEffect(() => {
    if (
      sourceType !== "audiobook" ||
      !contentId ||
      !hasCore ||
      usesLocalAudiobookMedia ||
      rssAudiobook
    ) {
      setLiveAudiobookMedia(undefined);
      return;
    }
    const controller = new AbortController();
    setLiveAudiobookMedia((previous) =>
      previous?.identity === identity ? previous : { identity },
    );
    void audiobookApi
      .getMediaAccess(contentId, audiobookTrackIndex, {
        signal: controller.signal,
      })
      .then((access) => {
        if (controller.signal.aborted || cache.getScope() !== scope) return;
        setLiveAudiobookMedia({
          identity,
          audioUrl: `${resolveBackendResourceUrl(access.audio_url, { accessTokenFallback: "never" })}${coreAudioFragment}`,
        });
      })
      .catch((error) => {
        if (!controller.signal.aborted && cache.getScope() === scope)
          setLiveAudiobookMedia({ identity, error });
      });
    return () => controller.abort();
  }, [
    audiobookTrackIndex,
    cache,
    contentId,
    hasCore,
    coreMediaRevision,
    coreAudioFragment,
    identity,
    mediaReload,
    rssAudiobook,
    scope,
    sourceType,
    usesLocalAudiobookMedia,
  ]);
  const currentLiveMedia =
    liveAudiobookMedia?.identity === identity ? liveAudiobookMedia : undefined;
  const needsLiveAudiobookMedia = Boolean(
    sourceType === "audiobook" &&
    coreBundle &&
    !usesLocalAudiobookMedia &&
    !rssAudiobook,
  );
  const liveAudioUrl = currentLiveMedia?.audioUrl;
  const bundle = useMemo<ContentBundle | undefined>(
    () =>
      needsLiveAudiobookMedia && coreBundle
        ? { ...coreBundle, audio_url: liveAudioUrl ?? "" }
        : coreBundle,
    [coreBundle, liveAudioUrl, needsLiveAudiobookMedia],
  );
  const { refresh: refreshRemote } = remote.actions;
  const refreshCore = useCallback(() => {
    if (rssAudiobook) {
      setRssReload((value) => value + 1);
      return Promise.resolve();
    }
    if (currentLocal?.bundle || currentLocal?.error)
      setLocalReload((value) => value + 1);
    else return refreshRemote({ cancelRefetch: false });
  }, [currentLocal?.bundle, currentLocal?.error, refreshRemote, rssAudiobook]);
  const transcribeAudiobook = useCallback(async () => {
    if (sourceType !== "audiobook" || !contentId || !bundle) return;
    const rssTrackId = bundle.metadata?.track_id;
    if (rssAudiobook && typeof rssTrackId === "string") {
      await audiobookApi.transcribeTrack(contentId, rssTrackId, true);
      setRssReload((value) => value + 1);
      return;
    }
    await audiobookApi.transcribe(contentId, audiobookTrackIndex, true);
    await refreshCore();
  }, [
    audiobookTrackIndex,
    bundle,
    contentId,
    refreshCore,
    rssAudiobook,
    sourceType,
  ]);
  const subtitleUpdates = useAudiobookSubtitleUpdates({
    cache,
    request: authFetch,
    bookId: contentId,
    track: audiobookTrackIndex,
    currentRevision: coreBundle
      ? String(coreBundle.metadata?.subtitle_revision ?? "unknown")
      : undefined,
    refreshCore,
    isCoreRefreshing: remoteEnabled && remote.data.isRefreshing,
    enabled:
      sourceType === "audiobook" &&
      !rssAudiobook &&
      Boolean(remoteEnabled || currentLocal?.sharesActiveBackend),
    queryClient: getWebClientReadQueryClient(),
  });
  const transcriptChoices = useAudiobookTranscriptChoices({
    cache,
    bookId: contentId,
    trackId:
      typeof bundle?.metadata?.track_id === "string"
        ? bundle.metadata.track_id
        : null,
    sourceRevision:
      typeof bundle?.metadata?.source_revision === "string"
        ? bundle.metadata.source_revision
        : typeof bundle?.metadata?.media_revision === "string"
          ? bundle.metadata.media_revision
          : null,
    enabled:
      sourceType === "audiobook" &&
      Boolean(bundle) &&
      (rssAudiobook
        ? !offlineChapterRecord
        : bundle?.metadata?.managed === true &&
          (remoteEnabled || currentLocal?.sharesActiveBackend === true)),
    onSelected: async (selection, operation) => {
      if (!operation.isCurrent()) return;
      if (rssAudiobook) {
        const transcript = await runWithRequestDeadline(
          (signal) =>
            audiobookApi.getTrackTranscript(
              selection.book_id,
              selection.track_id,
              { signal, refresh: true },
            ),
          15_000,
          operation.signal,
        );
        if (!operation.isCurrent()) return;
        if (
          transcript.source_revision !== selection.source_revision ||
          transcript.transcript_revision !==
            selection.selected.transcript_revision ||
          transcript.status !== "ready"
        )
          throw new Error("transcript_refresh_changed");
        setRssState((previous) =>
          previous?.identity === identity && previous.bundle
            ? {
                ...previous,
                status: "ready",
                bundle: {
                  ...previous.bundle,
                  full_text: transcript.segments
                    .map((segment) => segment.text)
                    .join(" "),
                  blocks: transcript.segments.map((segment, index) => ({
                    type: "audio_segment",
                    block_id: `${selection.track_id}:${index}`,
                    anchor_id: `${selection.track_id}:${index}`,
                    text: segment.text,
                    sentences: [segment.text],
                    start_time: segment.start_time,
                    end_time: segment.end_time,
                  })),
                  metadata: {
                    ...previous.bundle.metadata,
                    subtitle_revision: transcript.transcript_revision,
                    transcript_status: "ready",
                  },
                },
              }
            : previous,
        );
      } else if (currentLocal?.sharesActiveBackend) {
        // Only the admitted same backend, never a same-ID remote substitute for
        // the independent Desktop device plane. Retain the healthy audio URL.
        const fresh = await runWithRequestDeadline(
          async (signal) =>
            (await getContentPlayerBundle(
              "audiobook",
              selection.book_id,
              new URLSearchParams({ track: String(audiobookTrackIndex) }),
              { signal, audiobookOrigin: "remote" },
            )) as ContentBundle,
          15_000,
          operation.signal,
        );
        if (!operation.isCurrent()) return;
        if (
          fresh.metadata?.subtitle_revision !==
          selection.selected.transcript_revision
        )
          throw new Error("transcript_refresh_changed");
        setLocal((previous) =>
          previous?.identity === identity && previous.bundle
            ? {
                ...previous,
                bundle: { ...fresh, audio_url: previous.bundle.audio_url },
              }
            : previous,
        );
      } else {
        const outcome = await refreshRemote({ cancelRefetch: false });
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
  const { retry: retrySubtitleStatus } = subtitleUpdates.actions;
  const podcastUpdates = usePodcastSubtitleUpdates({
    cache,
    request: authFetch,
    episodeId:
      validLink && sourceType === "podcast" ? Number(contentId) : undefined,
    currentRevision: bundle
      ? String(bundle.metadata?.transcript_revision ?? "unknown")
      : remote.data.error
        ? "missing"
        : undefined,
    refreshCore,
    isCoreRefreshing: remote.data.isRefreshing,
    enabled: sourceType === "podcast" && remoteEnabled,
    queryClient: getWebClientReadQueryClient(),
  });
  const { retry: retryPodcastStatus } = podcastUpdates.actions;
  const refresh = useCallback(() => {
    if (
      cache.getAdmission() !== admission ||
      !scope ||
      !validLink ||
      !contentId ||
      !supported
    )
      return;
    const coreRetry = retryActiveAudioPreparation(
      cache,
      {
        sourceType: sourceType === "audiobook" ? "audiobook" : "podcast",
        contentId,
        trackIndex: audiobookTrackIndex,
        locale,
      },
      refreshCore,
    );
    // Retry a failed grant independently of unchanged retained text. Optional
    // transcript/progress refreshes must not replace healthy playback.
    if (currentLiveMedia?.error) {
      setLiveAudiobookMedia({ identity });
      setMediaReload((value) => value + 1);
    }
    if (sourceType === "audiobook") void retrySubtitleStatus();
    if (sourceType === "podcast") void retryPodcastStatus();
    return coreRetry;
  }, [
    admission,
    audiobookTrackIndex,
    cache,
    contentId,
    currentLiveMedia?.error,
    identity,
    locale,
    refreshCore,
    retrySubtitleStatus,
    retryPodcastStatus,
    scope,
    sourceType,
    supported,
    validLink,
  ]);
  return {
    identity,
    scope,
    bundle: bundle as ContentBundle | undefined,
    audioError: currentLiveMedia?.error ?? null,
    error: !validLink
      ? INVALID_LINK
      : (currentRss?.error ??
        currentLocal?.error ??
        currentLiveMedia?.error ??
        (remoteEnabled ? remote.data.error : null)),
    loading: Boolean(
      validLink &&
      !bundle &&
      !currentRss?.error &&
      !currentLocal?.error &&
      !currentLiveMedia?.error &&
      ((needsLiveAudiobookMedia && !currentLiveMedia?.audioUrl) ||
        !remoteEnabled ||
        remote.data.isLoading),
    ),
    refreshFailed: Boolean(
      remote.data.cacheResult?.refreshFailed ||
      subtitleUpdates.data.error ||
      podcastUpdates.data.error,
    ),
    refresh,
    transcriptionStatus: rssAudiobook
      ? currentRss?.status
      : subtitleUpdates.data.status,
    transcribeAudiobook,
    transcriptChoices,
  };
}

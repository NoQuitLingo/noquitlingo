import { useCallback, useEffect, useMemo, useState } from "react";
import { useI18n } from "@noquitlingo/i18n/react";
import { playerCoreResource } from "@noquitlingo/shared/client-cache";
import {
  useAudiobookSubtitleUpdates,
  useAudiobookTranscriptChoices,
  useCacheAdmission,
  usePodcastSubtitleUpdates,
} from "@noquitlingo/shared";
import {
  audiobookApi,
  authService,
  runWithRequestDeadline,
} from "@noquitlingo/api";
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
import type { AudioDownloadRecord } from "@noquitlingo/shared";

import {
  rememberActiveAudio,
  retryActiveAudioPreparation,
} from "@noquitlingo/shared/local-data";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";
import { getSegmentSentences } from "./segmentText";
import type { usePodcastPlaybackSource } from "./usePodcastPlaybackSource";
import { usePrivatePodcastBundle } from "./usePrivatePodcastBundle";

const INVALID_LINK = new Error("incomplete_content_link");
const NO_OFFLINE_AUDIOBOOKS: readonly AudioDownloadRecord[] = [];

/** Keep the existing local-content plane ahead of remote cache/transport.
 * Local replies are already on-device and never persist their ephemeral port. */
export function useUnifiedPlayerCore(options: {
  sourceType?: string;
  contentId?: string;
  audiobookTrackIndex: number;
  audiobookOrigin: AudiobookContentOrigin;
  reloadVersion: number;
  podcastPlayback?: ReturnType<typeof usePodcastPlaybackSource>;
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
  const rssAudiobook = Boolean(
    sourceType === "audiobook" && contentId?.startsWith("rss-"),
  );
  const downloadIdentity = JSON.stringify([
    scope,
    epoch,
    downloadOwnerScope,
    contentId,
  ]);
  const [downloadSnapshot, setDownloadSnapshot] = useState<{
    identity: string;
    records: readonly AudioDownloadRecord[];
  }>();
  const currentDownloads =
    downloadSnapshot?.identity === downloadIdentity
      ? downloadSnapshot
      : undefined;
  const offlineAudiobookRecords =
    currentDownloads?.records ?? NO_OFFLINE_AUDIOBOOKS;
  useEffect(() => {
    if (!rssAudiobook) return;
    const isAdmitted = authService.captureLocalAdmissionGuard();
    let cancelled = false;
    let latestRead = 0;
    const refresh = () => {
      const read = ++latestRead;
      const publish = (records: readonly AudioDownloadRecord[]) => {
        if (
          cancelled ||
          read !== latestRead ||
          !isAdmitted() ||
          cache.getAdmission() !== admission
        )
          return;
        setDownloadSnapshot({ identity: downloadIdentity, records });
      };
      void listAudiobookDownloads(downloadOwnerScope)
        .then((records) =>
          publish(
            records.filter(
              (record) =>
                record.ownerScope === downloadOwnerScope &&
                record.parentId === contentId &&
                record.sourceType === "audiobook",
            ),
          ),
        )
        .catch(() => publish(NO_OFFLINE_AUDIOBOOKS));
    };
    refresh();
    const unsubscribe = subscribeAudiobookDownloads(refresh);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [
    admission,
    cache,
    contentId,
    downloadIdentity,
    downloadOwnerScope,
    rssAudiobook,
  ]);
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
    usesRetainedAudio?: boolean;
    insecureAudio?: boolean;
    checkingTranscript?: boolean;
    error?: unknown;
  }>();
  const offlineChapterRecord = offlineAudiobookRecords.find(
    (record) => record.chapterIndex === audiobookTrackIndex,
  );
  useEffect(() => {
    if (!rssAudiobook || !contentId || !validLink || !currentDownloads) {
      setRssState(undefined);
      return;
    }
    const controller = new AbortController();
    const isAdmitted = authService.captureLocalAdmissionGuard();
    const isCurrent = () =>
      !controller.signal.aborted &&
      isAdmitted() &&
      cache.getAdmission() === admission;
    void (async () => {
      const localAudioUrl = offlineChapterRecord
        ? await getAudiobookOfflinePlaybackUrl(offlineChapterRecord).catch(
            () => null,
          )
        : null;
      if (!isCurrent()) return;
      const retained = localAudioUrl ? offlineChapterRecord : undefined;
      const buildOfflineBundle = (): ContentBundle | null => {
        if (!retained || !localAudioUrl) return null;
        // Only the download publisher writes transcript snapshots, alongside
        // their matching source revision. Legacy/missing facts are audio-only.
        const segments =
          retained.sourceRevision && retained.transcriptRevision
            ? (retained.transcript ?? [])
            : [];
        const hasTranscript = segments.length > 0;
        return {
          id: `audiobook:${contentId}:${retained.chapterIndex ?? 0}`,
          source_type: "audiobook",
          title: retained.parentTitle,
          language: retained.language ?? undefined,
          audio_url: localAudioUrl,
          thumbnail_url: retained.artworkStorageRef ?? undefined,
          full_text: segments.map((segment) => segment.text).join(" "),
          blocks: segments.map((segment, index) => ({
            type: "audio_segment",
            block_id: `${retained.resourceId}:${index}`,
            anchor_id: `${retained.resourceId}:${index}`,
            text: segment.text,
            sentences: [segment.text],
            start_time: segment.startTime,
            end_time: segment.endTime,
          })),
          metadata: {
            book_id: contentId,
            book_title: retained.parentTitle,
            content_language: retained.transcriptLanguage,
            audio_language: retained.language,
            author: retained.creator ?? undefined,
            track_id: retained.resourceId,
            track_index: retained.chapterIndex ?? 0,
            media_revision: retained.mediaRevision,
            source_revision: retained.sourceRevision ?? undefined,
            subtitle_revision: hasTranscript
              ? retained.transcriptRevision
              : "missing",
            transcript_status: hasTranscript ? "ready" : "missing",
            track_count:
              retained.chapterCount ?? offlineAudiobookRecords.length,
            tracks: offlineAudiobookRecords.map((record) => ({
              index: record.chapterIndex ?? 0,
              track_id: record.resourceId,
              title: record.title,
              availability: "available",
            })),
            capabilities: {
              has_audio: true,
              has_timeline: true,
              has_segments: hasTranscript,
              supports_highlight: hasTranscript,
              supports_sentence_study: hasTranscript,
            },
          },
        };
      };
      const offlineBundle = buildOfflineBundle();
      const checkingTranscript = Boolean(scope);
      if (offlineBundle) {
        setRssState({
          identity,
          bundle: offlineBundle,
          usesRetainedAudio: true,
          checkingTranscript,
        });
      } else {
        setRssState((previous) =>
          previous?.identity === identity && !previous.usesRetainedAudio
            ? { ...previous, checkingTranscript, error: undefined }
            : { identity, checkingTranscript },
        );
      }
      if (!scope) {
        if (!offlineBundle) setRssState({ identity, error: INVALID_LINK });
        return;
      }
      try {
        const book = await audiobookApi.getBookDetails(contentId, {
          signal: controller.signal,
        });
        if (!isCurrent()) return;
        const chapter = book.chapters.find(
          (candidate) => candidate.track_index === audiobookTrackIndex,
        );
        if (
          retained &&
          (chapter?.track_id !== retained.resourceId ||
            !retained.sourceRevision ||
            chapter.media_revision !== retained.sourceRevision)
        )
          return;
        if (!chapter) throw INVALID_LINK;
        const sourceRevision = chapter.media_revision;
        let audioUrl = localAudioUrl ?? "";
        let insecureAudio = false;
        // Saved text does not wait for a new streaming credential. Media access
        // can enrich this same content identity independently when reachable.
        if (!localAudioUrl)
          void audiobookApi
            .getTrackMediaAccess(contentId, chapter.track_id, {
              signal: controller.signal,
            })
            .then((media) => {
              if (!isCurrent() || media.source_revision !== sourceRevision)
                return;
              insecureAudio = /^http:/i.test(media.audio_url.trimStart());
              audioUrl = insecureAudio
                ? ""
                : resolveBackendResourceUrl(media.audio_url, {
                    accessTokenFallback: "never",
                  });
              setRssState((previous) =>
                previous?.identity === identity && previous.bundle
                  ? {
                      ...previous,
                      insecureAudio,
                      bundle: { ...previous.bundle, audio_url: audioUrl },
                    }
                  : previous,
              );
            })
            .catch((error) => {
              if (!isCurrent()) return;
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
            retained?.artworkStorageRef ?? book.cover_image_url ?? undefined,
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
            content_language: transcript.content_language,
            audio_language: book.language,
            author: book.author ?? undefined,
            track_id: chapter.track_id,
            track_index: chapter.track_index,
            media_revision: retained?.mediaRevision ?? sourceRevision,
            source_revision: sourceRevision,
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
        // A saved negative result must not block a newly generated transcript.
        if (
          isCurrent() &&
          !offlineBundle?.blocks.length &&
          (transcript.status === "missing" || transcript.status === "failed")
        ) {
          transcript = await audiobookApi.getTrackTranscript(
            contentId,
            chapter.track_id,
            { signal: controller.signal, refresh: true },
          );
        }
        while (isCurrent()) {
          if (transcript.source_revision !== sourceRevision) {
            // Never attach a refreshed recording's text to a retained old file.
            if (!offlineBundle) throw new Error("audiobook_source_changed");
            break;
          }
          if (transcript.status === "ready" || !offlineBundle?.blocks.length) {
            setRssState({
              identity,
              bundle: buildBundle(transcript),
              insecureAudio,
              usesRetainedAudio: Boolean(retained),
            });
          }
          if (!["queued", "generating"].includes(transcript.status)) break;
          await new Promise<void>((resolve) =>
            window.setTimeout(resolve, 3000),
          );
          if (!isCurrent()) break;
          transcript = await audiobookApi.getTrackTranscript(
            contentId,
            chapter.track_id,
            { signal: controller.signal, refresh: true },
          );
        }
      } catch (error) {
        if (isCurrent() && !offlineBundle?.blocks.length) {
          setRssState({
            identity,
            ...(offlineBundle && {
              bundle: offlineBundle,
              usesRetainedAudio: true,
            }),
            error,
          });
        }
      } finally {
        if (isCurrent()) {
          setRssState((previous) =>
            previous?.identity === identity && previous.checkingTranscript
              ? { ...previous, checkingTranscript: false }
              : previous,
          );
        }
      }
    })();
    return () => controller.abort();
  }, [
    admission,
    audiobookTrackIndex,
    cache,
    contentId,
    currentDownloads,
    identity,
    offlineAudiobookRecords,
    offlineChapterRecord,
    rssAudiobook,
    rssReload,
    scope,
    validLink,
  ]);
  const currentRss = rssState?.identity === identity ? rssState : undefined;
  const privatePodcast = usePrivatePodcastBundle(
    downloadOwnerScope === scope ? downloadOwnerScope : null,
    validLink && sourceType === "podcast" ? Number(contentId) : undefined,
    options.podcastPlayback,
  );
  const isPrivatePodcast = Boolean(privatePodcast.bundle);
  const remoteEnabled = Boolean(
    scope &&
    validLink &&
    supported &&
    !privatePodcast.pending &&
    !isPrivatePodcast &&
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
  // Disabled queries can still expose a warm snapshot. Do not display it
  // while the playback owner's downloaded copy is being verified.
  const coreBundle = (privatePodcast.bundle ??
    currentRss?.bundle ??
    currentLocal?.bundle ??
    (remoteEnabled ? remote.data.value : undefined)) as
    ContentBundle | undefined;
  const usesLocalAudiobookMedia = Boolean(
    sourceType === "audiobook" && localProbe && currentLocal?.bundle,
  );
  const hasCore = Boolean(coreBundle);
  // Check the resolved chapter, not catalog flags, job success or a media URL.
  // The local provider can fall back to track zero for an out-of-range request.
  const audiobookTranscriptReady =
    sourceType === "audiobook" &&
    coreBundle?.id === `audiobook:${contentId}:${audiobookTrackIndex}` &&
    (coreBundle.metadata?.transcript_status == null ||
      coreBundle.metadata.transcript_status === "ready") &&
    coreBundle.metadata?.subtitle_revision !== "missing" &&
    coreBundle.blocks.some(
      (block) =>
        block.type === "audio_segment" &&
        typeof block.start_time === "number" &&
        block.start_time >= 0 &&
        typeof block.end_time === "number" &&
        Number.isFinite(block.end_time) &&
        block.end_time > block.start_time &&
        getSegmentSentences(block).length > 0,
    );
  useEffect(() => {
    if (
      !scope ||
      !validLink ||
      !contentId ||
      !hasCore ||
      isPrivatePodcast ||
      (sourceType === "audiobook" && !audiobookTranscriptReady) ||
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
    isPrivatePodcast,
    audiobookTranscriptReady,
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
                    content_language: transcript.content_language,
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
      !supported ||
      (sourceType === "podcast" && !remoteEnabled)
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
    remoteEnabled,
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
    isPrivatePodcast,
    checkingPrivatePodcast: privatePodcast.pending,
    insecureAudio: currentRss?.insecureAudio === true,
    audioError: currentLiveMedia?.error ?? null,
    error: !validLink
      ? INVALID_LINK
      : (currentRss?.error ??
        currentLocal?.error ??
        (remoteEnabled ? remote.data.error : null)),
    loading: Boolean(
      validLink &&
      ((sourceType === "audiobook" &&
        !audiobookTranscriptReady &&
        (currentRss?.checkingTranscript ||
          (remoteEnabled && remote.data.isRefreshing))) ||
        (!bundle &&
          !currentRss?.error &&
          !currentLocal?.error &&
          (!remoteEnabled || remote.data.isLoading))),
    ),
    audiobookTranscriptReady,
    refreshFailed: Boolean(
      (remoteEnabled && remote.data.cacheResult?.refreshFailed) ||
      subtitleUpdates.data.error ||
      (remoteEnabled && podcastUpdates.data.error),
    ),
    refresh,
    transcriptChoices,
  };
}

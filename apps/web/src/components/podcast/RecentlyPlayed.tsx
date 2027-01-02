/**
 * RecentlyPlayed - Shows episodes with incomplete playback for quick resume.
 */

import { useState, useEffect, useRef } from "react";
import { authService } from "@noquitlingo/api";
import type { CachedPodcastRecentItem } from "@noquitlingo/shared/client-cache";
import { Play, Clock, Loader2 } from "lucide-react";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  usePodcast,
  usePodcastPlaybackProgress,
} from "../../context/PodcastContext";
import { resolveListCoverImageUrl } from "../../utils/coverResource";
import { useOptionalDesktopRuntime } from "../../context/DesktopRuntimeContext";
import { getWebClientCache } from "../../lib/webClientCache";
import { useGlobalState } from "../../context/GlobalContext";
import { resolvePodcastReadAction } from "../../views/podcast/resolvePodcastReadAction";
import { useToast } from "../ui";
import PodcastArtworkImage from "./PodcastArtworkImage";
import { CoverRevealPlaceholder } from "../ui/CoverRevealPlaceholder";
import { resolveWebActionFailure } from "../../utils/actionFailureReporting";

type RecentlyPlayedItem = CachedPodcastRecentItem;

export interface RecentlyPlayedContextItem {
  episodeId: number;
  episodeTitle: string;
  feedId: number;
  feedTitle: string;
  positionSec: number;
  durationSec: number;
  progressPercent: number;
}

interface RecentlyPlayedProps {
  items: RecentlyPlayedItem[];
  error: MessageDescriptor | null;
  onRetry: () => void;
  onResume?: (item: RecentlyPlayedContextItem) => void;
}

function formatTime(seconds: number) {
  if (!seconds || !isFinite(seconds) || seconds < 0) return "0:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

function formatProgress(position: number, duration: number) {
  if (!duration) return 0;
  return Math.min(100, Math.round((position / duration) * 1000) / 10);
}

function ContinueArtwork({
  primary,
  fallback,
}: {
  primary?: string;
  fallback?: string;
}) {
  const [primaryUnavailable, setPrimaryUnavailable] = useState(false);
  const source = primaryUnavailable ? fallback : primary;
  return source ? (
    <PodcastArtworkImage
      key={source}
      src={source}
      alt=""
      referrerPolicy="no-referrer"
      className="absolute inset-0 h-full w-full object-cover transition-transform duration-700 group-hover:scale-110 group-focus-visible:scale-110"
      onUnavailable={
        fallback && !primaryUnavailable
          ? () => setPrimaryUnavailable(true)
          : undefined
      }
    />
  ) : null;
}

export default function RecentlyPlayed({
  items,
  error,
  onRetry,
  onResume,
}: RecentlyPlayedProps) {
  const { playEpisode, resumeLoadedEpisode, currentEpisode } = usePodcast();
  const { currentTime, duration } = usePodcastPlaybackProgress();
  const { formatMessage, t } = useI18n();
  const {
    state: { settings },
  } = useGlobalState();
  const desktopRuntime = useOptionalDesktopRuntime();
  const { addToast } = useToast();
  const [resolvingId, setResolvingId] = useState<number | null>(null);
  const pendingResume = useRef<AbortController | null>(null);
  useEffect(() => () => pendingResume.current?.abort(), []);

  async function handleResume(item: RecentlyPlayedItem) {
    const positionSec = item.episode.position_seconds ?? 0;
    const durationSec = item.episode.duration_seconds ?? 0;
    onResume?.({
      episodeId: item.episode.id,
      episodeTitle: item.episode.title,
      feedId: item.feed.id,
      feedTitle: item.feed.title,
      positionSec,
      durationSec,
      progressPercent: formatProgress(positionSec, durationSec),
    });
    pendingResume.current?.abort();
    if (resumeLoadedEpisode(item.episode.id)) {
      pendingResume.current = null;
      setResolvingId(null);
      return;
    }
    const controller = new AbortController();
    pendingResume.current = controller;
    const cache = getWebClientCache();
    const admission = cache.getAdmission();
    const runtimeCurrent = authService.captureRuntimeGuard();
    const isCurrent = () =>
      !controller.signal.aborted &&
      runtimeCurrent() &&
      cache.getAdmission() === admission;
    setResolvingId(item.episode.id);
    try {
      // Continue is a preview; the scoped episode owner supplies playback metadata.
      const resolved = await resolvePodcastReadAction(
        { ...item.episode, audio_url: "" },
        {
          allowDownloadedAudio: true,
          proxyPlaybackEnabled: settings.podcastProxyPlaybackEnabled,
          localOnly: desktopRuntime?.desktopRuntimeMode === "local-only",
          expectedScope: admission.scope,
          signal: controller.signal,
        },
      );
      if (!isCurrent()) return;
      await playEpisode(
        resolved.episode,
        item.feed,
        resolved.startPosition,
        null,
        {
          mode: "single",
          sourceName: t("podcast:continueListening.title"),
          entryPoint: "continue_listening",
          orderMode: "ordered",
        },
      );
    } catch (failure) {
      if (!isCurrent()) return;
      const feedback = resolveWebActionFailure(
        failure,
        {
          titleDescriptor: describeMessage(
            "podcast:player.audioUnavailableTitle",
          ),
          messageDescriptor: describeMessage(
            "podcast:player.playbackErrors.source",
          ),
        },
        { operation: "podcast.recently_played.resume" },
      );
      addToast(feedback.message, "error");
    } finally {
      if (pendingResume.current === controller && !controller.signal.aborted) {
        pendingResume.current = null;
        setResolvingId(null);
      }
    }
  }

  if (error) {
    return (
      <section
        role="status"
        className="rounded-xl border border-status-warning-fg/30 bg-status-warning-fg/10 p-4 text-sm text-status-warning-fg"
      >
        <p>{formatMessage(error)}</p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-2 rounded-lg border border-status-warning-fg/40 px-3 py-2 font-semibold hover:bg-status-warning-fg/10"
        >
          {t("common:actions.retry")}
        </button>
      </section>
    );
  }

  if (items.length === 0) {
    return null;
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Clock className="w-4 h-4 text-action-primary-bg" />
        <h2 className="text-sm font-medium text-text-muted uppercase tracking-wider">
          {t("podcast:continueListening.title")}
        </h2>
      </div>

      <div className="flex gap-3 overflow-x-auto pb-2 -mx-4 px-4 custom-scrollbar">
        {items.map((item) => {
          const isCurrentEp = currentEpisode?.id === item.episode.id;
          const episodeCover = resolveListCoverImageUrl(item.episode);
          const feedCover = resolveListCoverImageUrl(item.feed);
          const episodeOriginal =
            item.episode.artwork?.image_url?.trim() ||
            item.episode.image_url?.trim();
          const feedOriginal =
            item.feed.artwork?.image_url?.trim() || item.feed.image_url?.trim();
          // Compare the originals, not distinct thumbnail URLs. The feed
          // request can share its cache identity with the subscription grid.
          const useFeedCover = Boolean(
            feedCover && episodeOriginal && episodeOriginal === feedOriginal,
          );
          const coverImage = useFeedCover
            ? feedCover
            : episodeCover || feedCover;
          const otherCover = useFeedCover ? episodeCover : feedCover;
          const fallbackCover =
            otherCover === coverImage ? undefined : otherCover;

          const position = isCurrentEp
            ? currentTime
            : (item.episode.position_seconds ?? 0);
          const episodeDuration =
            isCurrentEp && duration > 0
              ? duration
              : (item.episode.duration_seconds ?? 0);

          const progress = formatProgress(position, episodeDuration);
          const remainingTime = Math.max(0, episodeDuration - position);

          return (
            <button
              key={item.episode.id}
              onClick={() => void handleResume(item)}
              disabled={resolvingId === item.episode.id}
              aria-busy={resolvingId === item.episode.id || undefined}
              className={`flex-shrink-0 w-32 sm:w-48 bg-surface-card border rounded-xl overflow-hidden hover:border-action-primary-bg/50 transition-all group ${isCurrentEp ? "border-action-primary-bg" : "border-border"}`}
            >
              <div className="cover-reveal-boundary relative aspect-square">
                {resolvingId === item.episode.id ? (
                  <div className="absolute inset-0 z-10 flex items-center justify-center bg-surface-canvas/60">
                    <Loader2
                      aria-hidden="true"
                      className="h-6 w-6 animate-spin text-action-primary-bg"
                    />
                  </div>
                ) : null}
                <div
                  aria-hidden="true"
                  className="absolute inset-0 bg-surface-raised flex items-center justify-center"
                >
                  <Play className="w-8 h-8 text-text-muted" />
                </div>
                <ContinueArtwork
                  key={JSON.stringify([coverImage, fallbackCover])}
                  primary={coverImage}
                  fallback={fallbackCover}
                />
                <CoverRevealPlaceholder />

                <div className="absolute bottom-0 left-0 right-0 h-1 bg-surface-canvas/80">
                  <div
                    className="h-full bg-action-primary-bg"
                    style={{ width: `${Math.min(100, progress)}%` }}
                  />
                </div>
              </div>

              <div className="p-2 text-start sm:p-3">
                <p className="text-xs sm:text-sm font-medium text-text-primary truncate">
                  {item.episode.title}
                </p>
                <p className="text-[10px] sm:text-xs text-text-muted truncate">
                  {item.feed.title}
                </p>
                <p className="text-[10px] sm:text-xs text-action-primary-bg/70 font-mono mt-0.5 sm:mt-1">
                  {remainingTime > 0
                    ? t("podcast:status.remaining", {
                        time: formatTime(remainingTime),
                      })
                    : t("podcast:status.completedWithMark")}
                </p>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

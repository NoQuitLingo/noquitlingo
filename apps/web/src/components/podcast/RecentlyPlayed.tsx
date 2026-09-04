/**
 * RecentlyPlayed - Shows episodes with incomplete playback for quick resume.
 */

import { useState, useEffect } from "react";
import { Play, Clock, Loader2 } from "lucide-react";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import type { PodcastEpisode, PodcastFeed } from "../../context/PodcastContext";
import {
  usePodcast,
  usePodcastPlaybackProgress,
} from "../../context/PodcastContext";
import { resolveListCoverImageUrl } from "../../utils/coverResource";
import { useOptionalDesktopRuntime } from "../../context/DesktopRuntimeContext";
import PodcastArtworkImage from "./PodcastArtworkImage";
import { resolveWebActionFailure } from "../../utils/actionFailureReporting";
import {
  podcastLibraryAdapter,
  type PodcastRecentlyPlayedItem,
} from "../../utils/podcastLibraryAdapter";

type RecentlyPlayedItem = PodcastRecentlyPlayedItem;

export interface RecentlyPlayedContextItem {
  episodeId: number;
  episodeTitle: string;
  feedId: number;
  feedTitle: string;
  positionSec: number;
  durationSec: number;
  progressPercent: number;
}

export interface RecentlyPlayedContextState {
  loading: boolean;
  items: RecentlyPlayedContextItem[];
}

interface RecentlyPlayedProps {
  onContextChange?: (state: RecentlyPlayedContextState) => void;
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

export default function RecentlyPlayed({
  onContextChange,
  onResume,
}: RecentlyPlayedProps = {}) {
  const { playEpisode, currentEpisode } = usePodcast();
  const { currentTime, duration } = usePodcastPlaybackProgress();
  const { formatMessage, t } = useI18n();
  const desktopRuntime = useOptionalDesktopRuntime();
  const [items, setItems] = useState<RecentlyPlayedItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<MessageDescriptor | null>(null);

  useEffect(() => {
    onContextChange?.({
      loading,
      items: items.slice(0, 8).map((item) => {
        const positionSec = item.episode.position_seconds ?? 0;
        const durationSec = item.episode.duration_seconds ?? 0;
        return {
          episodeId: item.episode.id,
          episodeTitle: item.episode.title,
          feedId: item.feed.id,
          feedTitle: item.feed.title,
          positionSec,
          durationSec,
          progressPercent: formatProgress(positionSec, durationSec),
        };
      }),
    });
  }, [items, loading, onContextChange]);

  useEffect(() => {
    void loadRecentlyPlayed();
  }, [desktopRuntime?.settings]);

  async function loadRecentlyPlayed() {
    try {
      setLoading(true);
      setError(null);
      const data = (await podcastLibraryAdapter.getRecentlyPlayed(
        5,
        desktopRuntime?.settings,
      )) as RecentlyPlayedItem[];

      const filtered = data.filter((item) => {
        const position = item.episode.position_seconds || 0;
        const itemDuration = item.episode.duration_seconds || 0;
        if (!itemDuration) return true;
        const remaining = Math.max(0, itemDuration - position);
        return remaining > 3;
      });

      setItems(filtered);
    } catch (loadError) {
      const feedback = resolveWebActionFailure(
        loadError,
        {
          titleDescriptor: describeMessage(
            "podcast:continueListening.unavailableTitle",
          ),
          messageDescriptor: describeMessage(
            "podcast:continueListening.unavailableMessage",
          ),
        },
        { operation: "podcast.recently_played.load" },
      );
      setError(feedback.messageDescriptor);
    } finally {
      setLoading(false);
    }
  }

  function handleResume(item: RecentlyPlayedItem) {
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
    const episode: PodcastEpisode = {
      id: item.episode.id,
      title: item.episode.title,
      audio_url: item.episode.audio_url,
      image_url: item.episode.image_url,
      artwork: item.episode.artwork,
    };
    const feed: PodcastFeed = {
      id: item.feed.id,
      title: item.feed.title,
      image_url: item.feed.image_url,
      artwork: item.feed.artwork,
    };
    void playEpisode(episode, feed, positionSec, null, {
      mode: "single",
      sourceName: t("podcast:continueListening.title"),
      entryPoint: "continue_listening",
      orderMode: "ordered",
    });
  }

  if (loading) {
    return (
      <div
        role="status"
        aria-label={t("podcast:continueListening.loading")}
        className="flex items-center justify-center py-8"
      >
        <Loader2
          aria-hidden="true"
          className="h-5 w-5 animate-spin text-text-muted"
        />
      </div>
    );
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
          onClick={() => void loadRecentlyPlayed()}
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
          const coverImage =
            resolveListCoverImageUrl(item.episode) ||
            resolveListCoverImageUrl(item.feed);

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
              onClick={() => handleResume(item)}
              className={`flex-shrink-0 w-32 sm:w-48 bg-surface-card border rounded-xl overflow-hidden hover:border-action-primary-bg/50 transition-all group ${isCurrentEp ? "border-action-primary-bg" : "border-border"}`}
            >
              <div className="relative aspect-square">
                {coverImage ? (
                  <PodcastArtworkImage
                    src={coverImage}
                    alt=""
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full bg-surface-raised flex items-center justify-center">
                    <Play className="w-8 h-8 text-text-muted" />
                  </div>
                )}

                <div className="absolute inset-0 flex items-center justify-center bg-action-primary-bg/60 opacity-0 transition-opacity group-hover:opacity-100">
                  <div className="w-8 h-8 sm:w-12 sm:h-12 bg-action-primary-bg rounded-full flex items-center justify-center">
                    <Play className="ml-0.5 h-4 w-4 text-text-inverse sm:h-5 sm:w-5" />
                  </div>
                </div>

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

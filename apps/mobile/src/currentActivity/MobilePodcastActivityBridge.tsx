import { useEffect, useMemo, useRef } from "react";
import { usePodcastStore } from "@lumoralingo/store";
import {
  createPodcastPlaybackActivityContribution,
  mediaActivity,
  podcastActivity,
  useActivitySource,
  type ActivityResourceRef,
  type LiveCaptionActivityStatus,
} from "@lumoralingo/shared/current-activity";

import { getPodcastPlaybackContextSnapshot } from "../features/podcast/podcastPlaybackContextSnapshot";
import { useMobilePodcastActivityMetadata } from "./mobilePodcastActivityMetadata";

const SOURCE_ID = "mobile:podcast-playback";
const PAUSE_CONFIRMATION_DELAY_MS = 100;

interface PlaybackObservation {
  episodeId: string;
  isPlaying: boolean;
  isFinished: boolean;
  positionMillis: number;
  playbackRate: number;
}

function toResource(
  episode: { id: number; title?: string } | null,
): ActivityResourceRef | null {
  if (!episode?.id) return null;
  return {
    type: "podcast_episode",
    id: String(episode.id),
    title: episode.title,
  };
}

function captionStatus(
  status: LiveCaptionActivityStatus | undefined,
): LiveCaptionActivityStatus {
  return status ?? "idle";
}

export function MobilePodcastActivityBridge() {
  const currentEpisode = usePodcastStore((state) => state.currentEpisode);
  const isPlaying = usePodcastStore((state) => state.isPlaying);
  const positionMillis = usePodcastStore((state) => state.position);
  const durationMillis = usePodcastStore((state) => state.duration);
  const playbackRate = usePodcastStore((state) => state.playbackRate);
  const metadata = useMobilePodcastActivityMetadata();
  const playbackContext = getPodcastPlaybackContextSnapshot();
  const playbackSource =
    playbackContext.mode !== "single" || playbackContext.sourceName
      ? {
          ...playbackContext,
          entryPoint: metadata.playbackSource?.entryPoint,
        }
      : metadata.playbackSource;
  const playbackQueue =
    playbackContext.mode === "single"
      ? metadata.queue
      : playbackContext.queue?.map((episode) => ({
          episode,
          feed: { title: episode.feed_title },
        }));
  const playbackQueueIndex = playbackQueue?.findIndex(
    (item) => String(item.episode.id) === String(currentEpisode?.id || ""),
  );
  const previousPlaybackRef = useRef<PlaybackObservation | null>(null);
  const previousCaptionStatusRef = useRef<LiveCaptionActivityStatus>("idle");
  const pauseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const roundedPositionSec = Math.floor(Math.max(0, positionMillis) / 1000);
  const roundedDurationSec = Math.max(0, durationMillis) / 1000;
  const contribution = useMemo(
    () =>
      createPodcastPlaybackActivityContribution({
        id: SOURCE_ID,
        platform: "mobile",
        currentEpisode,
        currentFeed:
          metadata.currentFeed ||
          (currentEpisode?.feed_title
            ? { title: currentEpisode.feed_title }
            : undefined),
        playback: {
          isPlaying,
          positionSec: roundedPositionSec,
          durationSec: roundedDurationSec,
          playbackRate,
        },
        playbackSource,
        queue: playbackQueue,
        queueIndex:
          playbackQueueIndex !== undefined && playbackQueueIndex >= 0
            ? playbackQueueIndex
            : metadata.queueIndex,
        liveCaptions: metadata.liveCaptions,
      }),
    [
      currentEpisode,
      isPlaying,
      metadata,
      playbackQueue,
      playbackQueueIndex,
      playbackRate,
      playbackSource,
      roundedDurationSec,
      roundedPositionSec,
    ],
  );
  const signature = useMemo(
    () => JSON.stringify(contribution?.state ?? null),
    [contribution?.state],
  );

  useActivitySource(
    SOURCE_ID,
    contribution
      ? {
          contribution,
          role: "companion",
          attention: "background",
          signature,
        }
      : null,
  );

  useEffect(() => {
    const resource = toResource(currentEpisode);
    const next: PlaybackObservation | null = resource
      ? {
          episodeId: resource.id!,
          isPlaying,
          isFinished: Boolean(currentEpisode?.is_finished),
          positionMillis: Math.max(0, positionMillis),
          playbackRate,
        }
      : null;
    const previous = previousPlaybackRef.current;
    previousPlaybackRef.current = next;

    if (
      !resource ||
      !next ||
      !previous ||
      previous.episodeId !== next.episodeId
    ) {
      if (pauseTimerRef.current) {
        clearTimeout(pauseTimerRef.current);
        pauseTimerRef.current = null;
      }
      return;
    }

    if (previous.isPlaying !== next.isPlaying) {
      if (next.isPlaying) {
        if (pauseTimerRef.current) {
          clearTimeout(pauseTimerRef.current);
          pauseTimerRef.current = null;
        }
        podcastActivity.playbackStarted({
          sourceId: SOURCE_ID,
          resource,
          positionSec: next.positionMillis / 1000,
          trigger: "native",
        });
      } else if (!next.isFinished) {
        if (pauseTimerRef.current) clearTimeout(pauseTimerRef.current);
        pauseTimerRef.current = setTimeout(() => {
          pauseTimerRef.current = null;
          const state = usePodcastStore.getState();
          if (
            String(state.currentEpisode?.id || "") !== next.episodeId ||
            state.isPlaying ||
            state.currentEpisode?.is_finished
          ) {
            return;
          }
          podcastActivity.playbackPaused({
            sourceId: SOURCE_ID,
            resource,
            positionSec: Math.max(0, state.position) / 1000,
            trigger: "native",
          });
        }, PAUSE_CONFIRMATION_DELAY_MS);
      }
    }

    if (!previous.isFinished && next.isFinished) {
      if (pauseTimerRef.current) {
        clearTimeout(pauseTimerRef.current);
        pauseTimerRef.current = null;
      }
      podcastActivity.playbackCompleted({
        sourceId: SOURCE_ID,
        resource,
        positionSec: next.positionMillis / 1000,
        trigger: "native",
      });
    }

    if (Math.abs(previous.playbackRate - next.playbackRate) >= 0.001) {
      podcastActivity.playbackRateChanged({
        sourceId: SOURCE_ID,
        resource,
        rate: next.playbackRate,
      });
    }

    if (next.positionMillis < previous.positionMillis - 1000) {
      mediaActivity.playbackRewound({
        sourceId: SOURCE_ID,
        resource,
        fromSec: previous.positionMillis / 1000,
        toSec: next.positionMillis / 1000,
        trigger: "native",
      });
    }
  }, [currentEpisode, isPlaying, playbackRate, positionMillis]);

  useEffect(() => () => {
    if (pauseTimerRef.current) clearTimeout(pauseTimerRef.current);
  });

  useEffect(() => {
    const resource = toResource(currentEpisode);
    const nextStatus = captionStatus(metadata.liveCaptions?.status);
    const previousStatus = previousCaptionStatusRef.current;
    previousCaptionStatusRef.current = nextStatus;
    if (!resource || previousStatus === nextStatus) return;

    if (nextStatus === "listening" || nextStatus === "synced") {
      podcastActivity.liveCaptionsActivated({
        sourceId: SOURCE_ID,
        resource,
        status: nextStatus,
        source: metadata.liveCaptions?.source ?? "realtime",
      });
      return;
    }
    if (nextStatus === "paused") {
      podcastActivity.liveCaptionsPaused({
        sourceId: SOURCE_ID,
        resource,
        source: metadata.liveCaptions?.source,
      });
      return;
    }
    if (nextStatus === "error") {
      podcastActivity.liveCaptionsFailed({
        sourceId: SOURCE_ID,
        resource,
        status: nextStatus,
      });
      return;
    }
    if (
      nextStatus === "idle" &&
      (previousStatus === "connecting" ||
        previousStatus === "listening" ||
        previousStatus === "synced" ||
        previousStatus === "paused" ||
        previousStatus === "stopping")
    ) {
      podcastActivity.liveCaptionsDeactivated({
        sourceId: SOURCE_ID,
        resource,
      });
    }
  }, [currentEpisode, metadata.liveCaptions]);

  return null;
}

export default MobilePodcastActivityBridge;

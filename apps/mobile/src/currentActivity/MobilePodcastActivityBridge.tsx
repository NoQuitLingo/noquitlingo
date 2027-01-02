import { useEffect, useMemo, useRef } from "react";
import { podcastApi } from "@noquitlingo/api";
import { usePodcastStore } from "@noquitlingo/store";
import {
  createPodcastPlaybackActivityContribution,
  createPodcastTasksActivityContribution,
  getPodcastBackgroundTasks,
  mediaActivity,
  podcastActivity,
  podcastTaskActivity,
  useActivitySource,
  usePodcastBackgroundTasks,
  type ActivityResourceRef,
  type LiveCaptionActivityStatus,
} from "@noquitlingo/shared/current-activity";

import { usePodcastPlaybackContextSnapshot } from "../features/podcast/podcastPlaybackContextSnapshot";
import { useMobilePodcastActivityMetadata } from "./mobilePodcastActivityMetadata";
import { createPollingGate } from "../utils/pollingGate";
import { MOBILE_TRANSCRIPTION_SOURCE } from "../features/podcast/podcastTranscriptRequests";

// The initiating request follows accepted jobs across navigation. This bridge
// only needs to reconcile tasks restored without that live owner.
function needsReconciliation(
  task: ReturnType<typeof getPodcastBackgroundTasks>[number],
) {
  return (
    task.platform === "mobile" &&
    task.kind === "transcription" &&
    task.sourceId !== MOBILE_TRANSCRIPTION_SOURCE
  );
}

const SOURCE_ID = "mobile:podcast-playback";
const TASK_SOURCE_ID = "mobile:podcast-background-tasks";
const PAUSE_CONFIRMATION_DELAY_MS = 100;

interface PlaybackObservation {
  episodeId: string;
  isPlaying: boolean;
  isFinished: boolean;
  positionMillis: number;
  playbackRate: number;
}

interface CaptionObservation {
  episodeId: string;
  status: LiveCaptionActivityStatus;
  activated: boolean;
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
  const backgroundTasks = usePodcastBackgroundTasks();
  const playbackContext = usePodcastPlaybackContextSnapshot();
  const playbackSource = useMemo(
    () =>
      playbackContext.mode !== "single" || playbackContext.sourceName
        ? {
            ...playbackContext,
            entryPoint: metadata.playbackSource?.entryPoint,
          }
        : metadata.playbackSource,
    [metadata.playbackSource, playbackContext],
  );
  const playbackQueue = useMemo(
    () =>
      playbackContext.mode === "single"
        ? metadata.queue
        : playbackContext.queue?.map((episode) => ({
            episode,
            feed: { title: episode.feed_title },
          })),
    [metadata.queue, playbackContext],
  );
  const currentEpisodeId = currentEpisode?.id;
  const playbackQueueIndex = useMemo(
    () =>
      playbackQueue?.findIndex(
        (item) => String(item.episode.id) === String(currentEpisodeId || ""),
      ),
    [currentEpisodeId, playbackQueue],
  );
  const previousPlaybackRef = useRef<PlaybackObservation | null>(null);
  const previousCaptionRef = useRef<CaptionObservation | null>(null);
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

  const taskContribution = useMemo(
    () =>
      createPodcastTasksActivityContribution({
        id: TASK_SOURCE_ID,
        platform: "mobile",
        tasks: backgroundTasks,
      }),
    [backgroundTasks],
  );
  const taskSignature = useMemo(
    () => JSON.stringify(taskContribution?.state ?? null),
    [taskContribution?.state],
  );

  useActivitySource(
    TASK_SOURCE_ID,
    taskContribution
      ? {
          contribution: taskContribution,
          role: "companion",
          attention: "background",
          signature: taskSignature,
        }
      : null,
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

  const runTranscriptionPoll = useMemo(createPollingGate, []);
  const mobileTranscriptionTaskIds = useMemo(
    () =>
      backgroundTasks
        .filter(needsReconciliation)
        .map((task) => task.id)
        .sort()
        .join("|"),
    [backgroundTasks],
  );

  useEffect(() => {
    if (!mobileTranscriptionTaskIds) return;
    let disposed = false;

    const reconcile = async () => {
      const tasks = getPodcastBackgroundTasks().filter(needsReconciliation);
      await Promise.all(
        tasks.map(async (task) => {
          const episodeId = Number(task.resource.id);
          if (!Number.isFinite(episodeId) || episodeId <= 0) return;
          try {
            const activeJob =
              await podcastApi.getCurrentTranscriptionJob(episodeId);
            if (disposed) return;
            const activeStatus = String(activeJob?.status || "").toLowerCase();
            const operation =
              task.operation === "retranscribe" ? "retranscribe" : "transcribe";
            if (activeStatus === "pending" || activeStatus === "queued") {
              podcastTaskActivity.transcriptionStage({
                taskId: task.id,
                platform: task.platform,
                sourceId: task.sourceId,
                resource: task.resource,
                stage: "queued",
                operation,
              });
              return;
            }
            if (activeStatus === "processing") {
              podcastTaskActivity.transcriptionStage({
                taskId: task.id,
                platform: task.platform,
                sourceId: task.sourceId,
                resource: task.resource,
                stage: "transcribing",
                operation,
              });
              return;
            }

            const items = await podcastApi.getEpisodesBatch([episodeId]);
            if (disposed) return;
            const status = String(
              items?.[0]?.episode?.transcript_status || activeStatus,
            ).toLowerCase();
            const taskRef = {
              taskId: task.id,
              platform: task.platform,
              sourceId: task.sourceId,
              resource: task.resource,
            };
            if (status === "completed") {
              podcastTaskActivity.transcriptionCompleted(taskRef);
            } else if (status === "failed" || status === "cancelled") {
              podcastTaskActivity.transcriptionFailed({
                ...taskRef,
                errorCode:
                  status === "cancelled"
                    ? "transcription_cancelled"
                    : "transcription_failed",
              });
            }
          } catch {
            // A transient polling failure must not terminate an accepted job.
          }
        }),
      );
    };

    void runTranscriptionPoll(reconcile);
    const interval = setInterval(() => {
      void runTranscriptionPoll(reconcile);
    }, 5000);
    return () => {
      disposed = true;
      clearInterval(interval);
    };
  }, [mobileTranscriptionTaskIds, runTranscriptionPoll]);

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

  useEffect(
    () => () => {
      if (pauseTimerRef.current) clearTimeout(pauseTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    const resource = toResource(currentEpisode);
    if (!resource) {
      previousCaptionRef.current = null;
      return;
    }

    const episodeId = resource.id!;
    const nextStatus = captionStatus(metadata.liveCaptions?.status);
    const previous = previousCaptionRef.current;
    const sameEpisode = previous?.episodeId === episodeId;
    const previousStatus = sameEpisode ? previous?.status : undefined;
    let activated = Boolean(sameEpisode && previous?.activated);

    if (nextStatus === "listening" || nextStatus === "synced") {
      if (!activated) {
        podcastActivity.liveCaptionsActivated({
          sourceId: SOURCE_ID,
          resource,
          status: nextStatus,
          source: metadata.liveCaptions?.source ?? "realtime",
        });
        activated = true;
      }
    } else if (
      nextStatus === "paused" &&
      activated &&
      previousStatus !== "paused"
    ) {
      podcastActivity.liveCaptionsPaused({
        sourceId: SOURCE_ID,
        resource,
        source: metadata.liveCaptions?.source,
      });
    } else if (nextStatus === "error") {
      if (!sameEpisode || previousStatus !== "error") {
        podcastActivity.liveCaptionsFailed({
          sourceId: SOURCE_ID,
          resource,
          status: nextStatus,
        });
      }
      activated = false;
    } else if (
      nextStatus === "idle" &&
      sameEpisode &&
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
      activated = false;
    }

    previousCaptionRef.current = {
      episodeId,
      status: nextStatus,
      activated,
    };
  }, [currentEpisode, metadata.liveCaptions]);

  return null;
}

export default MobilePodcastActivityBridge;

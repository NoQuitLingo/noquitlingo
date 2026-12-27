import { useMemo } from "react";
import { Platform } from "react-native";
import { authService } from "@noquitlingo/api";
import {
  isPodcastPlaybackNearCompletion,
  notifyContentProgressChanged,
} from "@noquitlingo/shared";
import { captureMobilePodcastPositionWriter } from "@noquitlingo/shared/local-data";
import { useEventCallback } from "../../hooks/useEventCallback";
import { audioService } from "../../services/AudioService";
import { reportMobileActionFailure } from "../../utils/mobileActionFailure";
import type { InlineAudioObservation } from "./useInlineExpoAudioPlayer";

export function usePodcastIntensiveProgress({
  episodeId,
  sessionKey,
  repeating,
  saveDownload,
}: {
  episodeId: number | null;
  sessionKey: string;
  repeating: boolean;
  saveDownload?: (
    observation: InlineAudioObservation,
    finished: boolean,
  ) => void;
}) {
  const session = useMemo(() => {
    if (!episodeId || !Number.isInteger(episodeId) || episodeId < 1) return;
    const current = authService.captureLocalAdmissionGuard();
    const write = captureMobilePodcastPositionWriter(
      episodeId,
      Platform.OS === "ios" ? "ios" : "android",
      () => audioService.getDeviceId(),
    );
    const id = episodeId;
    let finished = false;
    let lastPlaying: InlineAudioObservation | null = null;
    function checkpoint(
      observation: InlineAudioObservation | null,
      reason: "playing" | "pause" | "finish",
    ) {
      if (!current() || observation?.sessionKey !== sessionKey) return;
      const {
        positionSeconds,
        durationSeconds,
        playbackRate = 1,
      } = observation;
      const atEnd = reason === "finish";
      // A pause or teardown after the native end must not overwrite the final
      // observation. A real replay can move the cursor back without unfinishing.
      if (finished && reason !== "playing") return;
      const seconds =
        atEnd && durationSeconds > 0 ? durationSeconds : positionSeconds;
      if (!Number.isFinite(seconds) || seconds < 0) return;
      finished = atEnd;
      lastPlaying = reason === "playing" ? observation : null;
      if (reason !== "playing") {
        saveDownload?.({ ...observation, positionSeconds: seconds }, atEnd);
      }
      void write?.(seconds, durationSeconds, playbackRate, reason)?.catch(
        (error) => {
          reportMobileActionFailure(error, {
            operation: "podcast.intensive.position",
            severity: "warning",
          });
        },
      );
      if (atEnd) {
        notifyContentProgressChanged({
          sourceType: "podcast",
          contentId: String(id),
          status: "finished",
          origin: "mobile",
        });
      }
    }
    return {
      checkpoint,
      isFinished: () => finished,
      // The display clock can already show an unconfirmed seek or a reset to zero.
      pause: () => checkpoint(lastPlaying, "pause"),
    };
  }, [episodeId, saveDownload, sessionKey]);

  const onPlayback = useEventCallback(
    (observation: InlineAudioObservation, ended: boolean) => {
      if (!session || repeating) return;
      const complete =
        ended ||
        isPodcastPlaybackNearCompletion(
          observation.positionSeconds,
          observation.durationSeconds,
        );
      session.checkpoint(observation, complete ? "finish" : "playing");
    },
  );
  return {
    onPlayback,
    onPause: session?.pause,
    isFinished: session?.isFinished,
  };
}

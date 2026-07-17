import { useCallback, useEffect, useRef } from "react";
import { useRouter } from "expo-router";
import { podcastApi, type PodcastEpisode } from "@lumoralingo/api";
import { useDownloadStore } from "@lumoralingo/store";

import { resolveTranscriptStatus } from "../../components/podcast/transcriptStatus";
import { mobileRoutes } from "../../navigation/routes";
import { downloadService } from "../../services/DownloadService";
import { showNativeAlert } from "../../components/ui/nativeDialog";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import {
  getScopedPodcastActiveDownload,
  getScopedPodcastDownload,
} from "./downloadScope";
import {
  getPodcastTranscriptStartRequirement,
  resolveCanonicalPodcastTranscriptAction,
} from "./transcriptionAction";

type TranscriptStatusByEpisodeId = Record<number, string>;

export interface UsePodcastIntensiveListeningActionOptions {
  feedId?: number;
  podcastScopeKey?: string | null;
  transcriptStatusByEpisodeId?: TranscriptStatusByEpisodeId;
  upsertEpisodeTranscriptStatus?: (episodeId: number, status: string) => void;
  isStillActive?: (episodeId: number) => boolean;
  onStartingChange?: (isStarting: boolean) => void;
  onTranscriptStatusPolled?: () => void;
}

const alwaysActive = () => true;

export function usePodcastIntensiveListeningAction({
  podcastScopeKey,
  transcriptStatusByEpisodeId,
  upsertEpisodeTranscriptStatus,
  isStillActive = alwaysActive,
  onStartingChange,
  onTranscriptStatusPolled,
}: UsePodcastIntensiveListeningActionOptions) {
  const router = useRouter();
  const downloadMap = useDownloadStore((state) => state.downloads);
  const activeDownloadMap = useDownloadStore((state) => state.activeDownloads);
  const transcriptPollTimersRef = useRef<
    Record<number, ReturnType<typeof setTimeout>>
  >({});

  const clearTranscriptPollTimer = useCallback((episodeId: number) => {
    const timer = transcriptPollTimersRef.current[episodeId];
    if (timer) {
      clearTimeout(timer);
      delete transcriptPollTimersRef.current[episodeId];
    }
  }, []);

  const pollTranscriptStatus = useCallback(
    async (episodeId: number) => {
      try {
        const activeJob = await podcastApi.getCurrentTranscriptionJob(episodeId);
        const items = activeJob
          ? null
          : await podcastApi.getEpisodesBatch([episodeId]);
        if (!isStillActive(episodeId)) {
          return;
        }

        const status = resolveTranscriptStatus(
          activeJob?.status || items?.[0]?.episode?.transcript_status,
        );
        upsertEpisodeTranscriptStatus?.(episodeId, status);
        onTranscriptStatusPolled?.();

        if (status === "pending" || status === "processing") {
          clearTranscriptPollTimer(episodeId);
          transcriptPollTimersRef.current[episodeId] = setTimeout(() => {
            void pollTranscriptStatus(episodeId);
          }, 5000);
          return;
        }

        clearTranscriptPollTimer(episodeId);
        if (status === "completed") {
          router.push(mobileRoutes.unifiedPlayer("podcast", episodeId) as never);
        }
      } catch {
        if (!isStillActive(episodeId)) {
          return;
        }
        clearTranscriptPollTimer(episodeId);
        transcriptPollTimersRef.current[episodeId] = setTimeout(() => {
          void pollTranscriptStatus(episodeId);
        }, 5000);
      }
    },
    [
      clearTranscriptPollTimer,
      isStillActive,
      onTranscriptStatusPolled,
      router,
      upsertEpisodeTranscriptStatus,
    ],
  );

  useEffect(() => {
    return () => {
      Object.values(transcriptPollTimersRef.current).forEach((timer) => {
        clearTimeout(timer);
      });
      transcriptPollTimersRef.current = {};
    };
  }, []);

  const openIntensiveListening = useCallback(
    async (episode: PodcastEpisode) => {
      const actionEpisodeId = episode.id;
      const action = await resolveCanonicalPodcastTranscriptAction({
        episodeId: actionEpisodeId,
        localStatus:
          transcriptStatusByEpisodeId?.[actionEpisodeId] ||
          episode.transcript_status,
        fetchEpisodeStatus: async (episodeId) => {
          const activeJob = await podcastApi.getCurrentTranscriptionJob(episodeId);
          if (activeJob) {
            return activeJob.status;
          }
          const items = await podcastApi.getEpisodesBatch([episodeId]);
          return items?.[0]?.episode?.transcript_status;
        },
        upsertEpisodeTranscriptStatus,
      });

      if (action.kind === "open") {
        router.push(
          mobileRoutes.unifiedPlayer("podcast", actionEpisodeId) as never,
        );
        return;
      }

      if (action.kind === "wait") {
        showNativeNotice({
          title: "Transcription in progress",
          message: "Please wait for the transcript to complete.",
          tone: "info",
        });
        void pollTranscriptStatus(actionEpisodeId);
        return;
      }

      if (!podcastScopeKey) {
        showNativeNotice({
          title: "Preparing account",
          message: "Podcast downloads are still loading.",
          tone: "info",
        });
        return;
      }

      let downloadedAudio = getScopedPodcastDownload(
        downloadMap,
        actionEpisodeId,
        podcastScopeKey,
      );
      const activeDownload = getScopedPodcastActiveDownload(
        activeDownloadMap,
        actionEpisodeId,
        podcastScopeKey,
      );
      const startRequirement = getPodcastTranscriptStartRequirement({
        action,
        hasDownloadedAudio: Boolean(downloadedAudio?.localPath),
        hasActiveDownload: Boolean(activeDownload),
      });

      if (startRequirement === "wait-for-download") {
        showNativeNotice({
          title: "Download in progress",
          message:
            "Transcription will be available after the audio download finishes.",
          tone: "info",
        });
        return;
      }

      try {
        onStartingChange?.(true);
        if (startRequirement === "download-first") {
          showNativeNotice({
            title: "Downloading audio",
            message:
              "The downloaded file keeps transcript timing aligned with playback.",
            tone: "info",
          });
          await downloadService.downloadEpisode(episode);
          if (!isStillActive(actionEpisodeId)) {
            return;
          }
          downloadedAudio = getScopedPodcastDownload(
            useDownloadStore.getState().downloads,
            actionEpisodeId,
            podcastScopeKey,
          );
        }

        if (!downloadedAudio?.localPath) {
          throw new Error("Downloaded podcast audio is unavailable");
        }

        upsertEpisodeTranscriptStatus?.(actionEpisodeId, "pending");
        const response = await podcastApi.startMobileTranscriptionJob(
          actionEpisodeId,
          {
            fileUri: downloadedAudio.localPath,
            fileName: `${actionEpisodeId}.mp3`,
            mimeType: "audio/mpeg",
            force: action.force,
          },
        );

        if (!isStillActive(actionEpisodeId)) {
          return;
        }

        const nextStatus = resolveTranscriptStatus(response.status);
        upsertEpisodeTranscriptStatus?.(actionEpisodeId, nextStatus);
        onTranscriptStatusPolled?.();

        if (nextStatus === "completed") {
          router.push(
            mobileRoutes.unifiedPlayer("podcast", actionEpisodeId) as never,
          );
          return;
        }

        if (nextStatus === "pending" || nextStatus === "processing") {
          void pollTranscriptStatus(actionEpisodeId);
        }

        showNativeNotice({
          title:
            action.kind === "retry"
              ? "Retry queued"
              : "Transcription queued",
          message:
            "We will open Intensive Listening when the transcript is ready.",
          tone: "success",
        });
      } catch (error) {
        if (!isStillActive(actionEpisodeId)) {
          return;
        }
        console.error(error);
        upsertEpisodeTranscriptStatus?.(actionEpisodeId, "failed");
        void showNativeAlert({
          title: "Transcription failed",
          message: "Could not start transcription.",
        });
      } finally {
        if (isStillActive(actionEpisodeId)) {
          onStartingChange?.(false);
        }
      }
    },
    [
      activeDownloadMap,
      downloadMap,
      isStillActive,
      onStartingChange,
      onTranscriptStatusPolled,
      podcastScopeKey,
      pollTranscriptStatus,
      router,
      transcriptStatusByEpisodeId,
      upsertEpisodeTranscriptStatus,
    ],
  );

  return {
    openIntensiveListening,
  };
}

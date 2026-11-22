import { useCallback, useEffect, useRef } from "react";
import { useRouter } from "expo-router";
import { File } from "expo-file-system";
import { podcastApi, type PodcastEpisode } from "@lumoralingo/api";
import { message as describeMessage } from "@lumoralingo/i18n";

import {
  podcastTaskActivity,
  type ActivityResourceRef,
} from "@lumoralingo/shared/current-activity";
import { useDownloadStore } from "@lumoralingo/store";

import { resolveTranscriptStatus } from "../../components/podcast/transcriptStatus";
import { mobileRoutes } from "../../navigation/routes";
import { downloadService } from "../../services/DownloadService";
import {
  dismissNativeNotice,
  showNativeNotice,
} from "../../components/ui/nativeNotice";
import {
  getScopedPodcastActiveDownload,
  getScopedPodcastDownload,
} from "./downloadScope";
import {
  getPodcastTranscriptStartRequirement,
  resolveCanonicalPodcastTranscriptAction,
} from "./transcriptionAction";
import { getPodcastTranscriptionFailureFeedback } from "./podcastTranscriptionFeedback";
import { reportMobileActionFailure } from "../../utils/mobileActionFailure";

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
  feedId,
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
  const transcriptActivityRefsRef = useRef<
    Record<
      number,
      {
        taskId: string;
        platform: "mobile";
        sourceId: string;
        resource: ActivityResourceRef;
      }
    >
  >({});
  const transcriptEpisodeTargetsRef = useRef<Record<number, PodcastEpisode>>(
    {},
  );
  const queuedNotices = useRef<
    Record<number, { jobId: string; noticeId: number }>
  >({});

  const clearTranscriptPollTimer = useCallback((episodeId: number) => {
    const timer = transcriptPollTimersRef.current[episodeId];
    if (timer) {
      clearTimeout(timer);
      delete transcriptPollTimersRef.current[episodeId];
    }
  }, []);

  const pollTranscriptStatus = useCallback(
    async (episodeId: number, jobId?: string) => {
      try {
        const jobById = jobId
          ? await podcastApi.getTranscriptionJob(jobId).catch(() => null)
          : null;
        const activeJob =
          jobById || (await podcastApi.getCurrentTranscriptionJob(episodeId));
        const items = activeJob
          ? null
          : await podcastApi.getEpisodesBatch([episodeId]);
        if (!isStillActive(episodeId)) {
          return;
        }

        const status = resolveTranscriptStatus(
          activeJob?.status || items?.[0]?.episode?.transcript_status,
        );
        const episode = transcriptEpisodeTargetsRef.current[episodeId];
        let activityRef = transcriptActivityRefsRef.current[episodeId];
        if (activeJob && !activityRef) {
          activityRef = {
            taskId: `podcast-transcription:${activeJob.id}`,
            platform: "mobile",
            sourceId: "mobile:podcast-transcription",
            resource: {
              type: "podcast_episode",
              id: String(episodeId),
              title: episode?.title,
              sourceId: feedId === undefined ? undefined : String(feedId),
            },
          };
          transcriptActivityRefsRef.current[episodeId] = activityRef;
          podcastTaskActivity.transcriptionStarted({
            ...activityRef,
            operation: "transcribe",
            executor:
              activeJob.trigger === "publisher_url"
                ? "server"
                : "mobile_upload",
            stage: status === "processing" ? "transcribing" : "queued",
          });
        } else if (
          activityRef &&
          (status === "pending" || status === "processing")
        ) {
          podcastTaskActivity.transcriptionStage({
            ...activityRef,
            operation: "transcribe",
            stage: status === "processing" ? "transcribing" : "queued",
          });
        }
        upsertEpisodeTranscriptStatus?.(episodeId, status);
        onTranscriptStatusPolled?.();

        const queued = queuedNotices.current[episodeId];
        if (queued && status !== "pending") {
          delete queuedNotices.current[episodeId];
          dismissNativeNotice(queued.noticeId);
          if (status === "processing" && activeJob?.id === queued.jobId) {
            showNativeNotice({
              message: describeMessage("podcast:transcription.startedNotice"),
              tone: "success",
            });
          }
        }

        if (status === "pending" || status === "processing") {
          clearTranscriptPollTimer(episodeId);
          transcriptPollTimersRef.current[episodeId] = setTimeout(() => {
            void pollTranscriptStatus(episodeId, activeJob?.id || jobId);
          }, 5000);
          return;
        }

        clearTranscriptPollTimer(episodeId);
        if (status === "completed") {
          if (activityRef) {
            podcastTaskActivity.transcriptionCompleted(activityRef);
            delete transcriptActivityRefsRef.current[episodeId];
          }
          router.push(
            mobileRoutes.unifiedPlayer("podcast", episodeId) as never,
          );
        } else if (status === "failed") {
          reportMobileActionFailure(activeJob, {
            operation: "podcast.transcription.status",
          });
          if (activityRef) {
            podcastTaskActivity.transcriptionFailed({
              ...activityRef,
              errorCode: activeJob?.error_code || "transcription_failed",
            });
            delete transcriptActivityRefsRef.current[episodeId];
          }
          showNativeNotice({
            ...(activeJob?.error_code === "podcast.transcription.not.started"
              ? {
                  message: describeMessage(
                    "errors:transcription.notStartedTitle",
                  ),
                }
              : activeJob?.error_code === "podcast.transcription.retry.later"
                ? { message: describeMessage("errors:service.message") }
                : getPodcastTranscriptionFailureFeedback(activeJob)),
            tone: "warning",
            dedupeKey: `podcast-transcription-failed:${episodeId}:${activeJob?.id || "current"}`,
          });
        }
      } catch (pollError) {
        if (!isStillActive(episodeId)) {
          return;
        }
        reportMobileActionFailure(pollError, {
          operation: "podcast.transcription.status_poll",
          severity: "warning",
        });
        clearTranscriptPollTimer(episodeId);
        transcriptPollTimersRef.current[episodeId] = setTimeout(() => {
          void pollTranscriptStatus(episodeId, jobId);
        }, 5000);
      }
    },
    [
      clearTranscriptPollTimer,
      feedId,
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
      transcriptEpisodeTargetsRef.current[actionEpisodeId] = episode;
      let action: Awaited<
        ReturnType<typeof resolveCanonicalPodcastTranscriptAction>
      >;
      try {
        action = await resolveCanonicalPodcastTranscriptAction({
          episodeId: actionEpisodeId,
          localStatus:
            transcriptStatusByEpisodeId?.[actionEpisodeId] ||
            episode.transcript_status,
          fetchEpisodeStatus: async (episodeId) => {
            const activeJob =
              await podcastApi.getCurrentTranscriptionJob(episodeId);
            if (activeJob) {
              return activeJob.status;
            }
            const items = await podcastApi.getEpisodesBatch([episodeId]);
            return items?.[0]?.episode?.transcript_status;
          },
          upsertEpisodeTranscriptStatus: (id, status) => {
            if (isStillActive(id)) upsertEpisodeTranscriptStatus?.(id, status);
          },
        });
      } catch (statusError) {
        if (!isStillActive(actionEpisodeId)) return;
        reportMobileActionFailure(statusError, {
          operation: "podcast.transcription.resolve_action",
        });
        showNativeNotice({
          ...getPodcastTranscriptionFailureFeedback(statusError),
          tone: "warning",
          dedupeKey: `podcast-transcription-status:${actionEpisodeId}`,
        });
        return;
      }

      if (!isStillActive(actionEpisodeId)) return;

      if (action.kind === "open") {
        router.push(
          mobileRoutes.unifiedPlayer("podcast", actionEpisodeId) as never,
        );
        return;
      }

      if (action.kind === "wait") {
        showNativeNotice({
          message: describeMessage(
            action.status === "pending"
              ? "podcast:transcription.queuedTitle"
              : "podcast:transcription.processingNotice",
          ),
          tone: "info",
        });
        void pollTranscriptStatus(actionEpisodeId);
        return;
      }

      if (!podcastScopeKey) {
        showNativeNotice({
          title: describeMessage("podcast:transcription.preparingAccountTitle"),
          message: describeMessage(
            "podcast:transcription.preparingAccountMessage",
          ),
          tone: "info",
        });
        return;
      }

      const startFromDownload = async () => {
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
            title: describeMessage(
              "podcast:transcription.downloadInProgressTitle",
            ),
            message: describeMessage(
              "podcast:transcription.downloadInProgressMessage",
            ),
            tone: "info",
          });
          return;
        }
        if (startRequirement === "download-first") {
          showNativeNotice({
            title: describeMessage("podcast:transcription.downloadingTitle"),
            message: describeMessage(
              "podcast:transcription.downloadingMessage",
            ),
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
          if (startRequirement === "download-first") return;
          throw new Error("Downloaded podcast audio is unavailable");
        }

        const transcriptionFile = new File(downloadedAudio.localPath);
        if (!transcriptionFile.exists) {
          throw new Error("Downloaded podcast audio is unavailable");
        }

        return podcastApi.startMobileTranscriptionJob(actionEpisodeId, {
          file: transcriptionFile as unknown as Blob,
          fileName: `${actionEpisodeId}.mp3`,
          force: action.force,
        });
      };

      try {
        onStartingChange?.(true);
        const publisherUrl = await podcastApi.usesPublisherTranscription();
        if (!isStillActive(actionEpisodeId)) return;
        const response = publisherUrl
          ? await podcastApi.startTranscriptionJob(actionEpisodeId, {
              force: action.force,
              executor: "publisher_url",
            })
          : await startFromDownload();
        if (!response || !isStillActive(actionEpisodeId)) return;

        const nextStatus = resolveTranscriptStatus(response.status);
        const activityRef = {
          taskId: `podcast-transcription:${
            response.job_id || `mobile:${podcastScopeKey}:${actionEpisodeId}`
          }`,
          platform: "mobile" as const,
          sourceId: "mobile:podcast-transcription",
          resource: {
            type: "podcast_episode",
            id: String(actionEpisodeId),
            title: episode.title,
            sourceId: feedId === undefined ? undefined : String(feedId),
          },
        };
        transcriptActivityRefsRef.current[actionEpisodeId] = activityRef;
        podcastTaskActivity.transcriptionStarted({
          ...activityRef,
          operation: action.force ? "retranscribe" : "transcribe",
          executor: publisherUrl ? "server" : "mobile_upload",
          stage: nextStatus === "processing" ? "transcribing" : "queued",
        });
        upsertEpisodeTranscriptStatus?.(actionEpisodeId, nextStatus);
        onTranscriptStatusPolled?.();

        if (nextStatus === "completed") {
          podcastTaskActivity.transcriptionCompleted(activityRef);
          delete transcriptActivityRefsRef.current[actionEpisodeId];
          router.push(
            mobileRoutes.unifiedPlayer("podcast", actionEpisodeId) as never,
          );
          return;
        }

        if (nextStatus === "failed") {
          reportMobileActionFailure(response, {
            operation: "podcast.transcription.start",
          });
          podcastTaskActivity.transcriptionFailed({
            ...activityRef,
            errorCode: "transcription_failed",
          });
          delete transcriptActivityRefsRef.current[actionEpisodeId];
          showNativeNotice({
            ...getPodcastTranscriptionFailureFeedback(response),
            tone: "warning",
            dedupeKey: `podcast-transcription-failed:${actionEpisodeId}:${response.job_id || "start"}`,
          });
          return;
        }

        if (nextStatus === "pending" || nextStatus === "processing") {
          const noticeId = showNativeNotice({
            message: describeMessage(
              nextStatus === "processing"
                ? "podcast:transcription.startedNotice"
                : action.kind === "retry"
                  ? "podcast:transcription.retryQueuedTitle"
                  : "podcast:transcription.queuedTitle",
            ),
            tone: "success",
          });
          if (nextStatus === "pending" && response.job_id) {
            queuedNotices.current[actionEpisodeId] = {
              jobId: response.job_id,
              noticeId,
            };
          }
          void pollTranscriptStatus(
            actionEpisodeId,
            response.job_id || undefined,
          );
        }
      } catch (error) {
        if (!isStillActive(actionEpisodeId)) {
          return;
        }

        reportMobileActionFailure(error, {
          operation: "podcast.transcription.start",
        });
        const activityRef = transcriptActivityRefsRef.current[actionEpisodeId];
        if (activityRef) {
          podcastTaskActivity.transcriptionFailed({
            ...activityRef,
            errorCode: "transcription_failed",
          });
          delete transcriptActivityRefsRef.current[actionEpisodeId];
          upsertEpisodeTranscriptStatus?.(actionEpisodeId, "failed");
        }
        showNativeNotice({
          ...getPodcastTranscriptionFailureFeedback(error),
          tone: "warning",
          dedupeKey: `podcast-transcription-failed:${actionEpisodeId}:start`,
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
      feedId,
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

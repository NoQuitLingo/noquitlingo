import { useCallback, useEffect, useRef } from "react";
import { useFocusEffect, useRouter } from "expo-router";
import { File } from "expo-file-system";
import {
  authService,
  podcastApi,
  type ClientCapabilities,
  type PodcastEpisode,
} from "@lumoralingo/api";
import {
  ensureClientCapabilities,
  refreshCapabilitiesOnRejection,
  useClientCapabilities,
} from "@lumoralingo/shared/client-policy";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";

import {
  podcastTaskActivity,
  type ActivityResourceRef,
} from "@lumoralingo/shared/current-activity";
import { useDownloadStore } from "@lumoralingo/store";

import { resolveTranscriptStatus } from "../../components/podcast/transcriptStatus";
import { nativeMultipartFetch } from "../../lib/nativeMultipartFetch";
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
  getPodcastTranscriptAction,
  getPodcastTranscriptStartRequirement,
} from "./transcriptionAction";
import { getPodcastTranscriptionFailureNotice } from "./podcastTranscriptionFeedback";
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
  watchDownloadedTranscripts?: boolean;
}

type TranscriptStatus = ReturnType<typeof resolveTranscriptStatus>;
type TranscriptActivity = {
  taskId: string;
  platform: "mobile";
  sourceId: string;
  resource: ActivityResourceRef;
};

function mobileInput(capabilities: ClientCapabilities | null | undefined) {
  const feature = capabilities?.features.podcast_transcription;
  if (feature?.state !== "available") return null;
  const input = feature.mobile_input;
  return input === "publisher_url" || input === "mobile_upload" ? input : null;
}

const alwaysActive = () => true;
const transcriptRequests = new Map<string, () => boolean>();

export function isPodcastTranscriptTracked(
  scopeKey: string,
  episodeId: number,
) {
  return transcriptRequests.get(`${scopeKey}:${episodeId}`)?.() === true;
}

function claimTranscriptRequest(
  scopeKey: string | null | undefined,
  episodeId: number,
) {
  const requestKey = `${scopeKey ?? ""}:${episodeId}`;
  if (transcriptRequests.get(requestKey)?.()) return;
  const isCurrent = authService.captureRuntimeGuard();
  transcriptRequests.set(requestKey, isCurrent);
  return {
    isCurrent,
    release: () => {
      if (transcriptRequests.get(requestKey) === isCurrent)
        transcriptRequests.delete(requestKey);
    },
  };
}

function isBusy(status: TranscriptStatus) {
  return status === "pending" || status === "processing";
}

function resolveJobStatus(status: string) {
  return status === "interrupted" || status === "cancelled"
    ? "failed"
    : resolveTranscriptStatus(status);
}

function saveDownloadedTranscriptStatus(
  scopeKey: string | null | undefined,
  episodeId: number,
  status: TranscriptStatus,
) {
  if (!scopeKey) return;
  const store = useDownloadStore.getState();
  const saved = getScopedPodcastDownload(store.downloads, episodeId, scopeKey);
  if (saved && saved.episode.transcript_status !== status) {
    store.updateDownloadEpisode(
      episodeId,
      { transcript_status: status },
      scopeKey,
    );
  }
}

export function usePodcastIntensiveListeningAction({
  feedId,
  podcastScopeKey,
  transcriptStatusByEpisodeId,
  upsertEpisodeTranscriptStatus,
  isStillActive = alwaysActive,
  onStartingChange,
  onTranscriptStatusPolled,
  watchDownloadedTranscripts = false,
}: UsePodcastIntensiveListeningActionOptions) {
  const router = useRouter();
  const canTranscribe = mobileInput(useClientCapabilities()) !== null;
  const downloadMap = useDownloadStore((state) => state.downloads);
  const activeDownloadMap = useDownloadStore((state) => state.activeDownloads);
  const mounted = useRef(true);
  const focusVersion = useRef(0);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useFocusEffect(
    useCallback(
      () => () => {
        focusVersion.current += 1;
      },
      [],
    ),
  );

  const trackTranscript = useCallback(
    async ({
      episode,
      isCurrent,
      isSurfaceCurrent,
      status,
      jobId,
      activityRef,
      queuedMessage,
    }: {
      episode: PodcastEpisode;
      isCurrent: () => boolean;
      isSurfaceCurrent: () => boolean;
      status: TranscriptStatus;
      jobId?: string;
      activityRef?: TranscriptActivity;
      queuedMessage?: MessageDescriptor;
    }) => {
      const episodeId = episode.id;
      let queuedNoticeId: number | undefined;
      while (isCurrent()) {
        try {
          const currentJob =
            await podcastApi.getCurrentTranscriptionJob(episodeId);
          if (!isCurrent()) return;
          const job =
            currentJob ||
            (jobId
              ? await podcastApi.getTranscriptionJob(jobId).catch(() => null)
              : null);
          if (!isCurrent()) return;
          const items = job
            ? null
            : await podcastApi.getEpisodesBatch([episodeId]);
          if (!isCurrent()) return;

          const nextStatus = job
            ? resolveJobStatus(job.status)
            : resolveTranscriptStatus(items?.[0]?.episode?.transcript_status);
          // The job can be accepted before the episode summary catches up.
          if (
            nextStatus !== "none" &&
            !(status === "processing" && nextStatus === "pending" && !job)
          ) {
            status = nextStatus;
          }
          saveDownloadedTranscriptStatus(podcastScopeKey, episodeId, status);

          if (job && !activityRef && isBusy(status)) {
            activityRef = {
              taskId: `podcast-transcription:${job.id}`,
              platform: "mobile",
              sourceId: "mobile:podcast-transcription",
              resource: {
                type: "podcast_episode",
                id: String(episodeId),
                title: episode.title,
                sourceId: feedId === undefined ? undefined : String(feedId),
              },
            };
            podcastTaskActivity.transcriptionStarted({
              ...activityRef,
              operation: "transcribe",
              executor:
                job.trigger === "publisher_url" ? "server" : "mobile_upload",
              stage: status === "processing" ? "transcribing" : "queued",
            });
          } else if (activityRef && isBusy(status)) {
            podcastTaskActivity.transcriptionStage({
              ...activityRef,
              operation: "transcribe",
              stage: status === "processing" ? "transcribing" : "queued",
            });
          }

          if (isSurfaceCurrent()) {
            upsertEpisodeTranscriptStatus?.(episodeId, status);
            onTranscriptStatusPolled?.();
          }

          if (queuedMessage && status !== "pending") {
            if (queuedNoticeId !== undefined)
              dismissNativeNotice(queuedNoticeId);
            queuedMessage = undefined;
            if (
              isSurfaceCurrent() &&
              status === "processing" &&
              job &&
              job.id === jobId
            ) {
              showNativeNotice({
                message: describeMessage("podcast:transcription.startedNotice"),
                tone: "success",
              });
            }
          }

          if (status === "completed") {
            if (activityRef)
              podcastTaskActivity.transcriptionCompleted(activityRef);
            if (isSurfaceCurrent()) {
              router.push(
                mobileRoutes.unifiedPlayer("podcast", episodeId) as never,
              );
            }
            return;
          }
          if (status === "failed") {
            reportMobileActionFailure(job, {
              operation: "podcast.transcription.status",
            });
            if (activityRef) {
              podcastTaskActivity.transcriptionFailed({
                ...activityRef,
                errorCode: job?.error_code || "transcription_failed",
              });
            }
            if (isSurfaceCurrent()) {
              showNativeNotice({
                ...(job?.error_code === "podcast.transcription.not.started"
                  ? {
                      message: describeMessage(
                        "errors:transcription.notStartedTitle",
                      ),
                    }
                  : job?.error_code === "podcast.transcription.retry.later"
                    ? { message: describeMessage("errors:service.message") }
                    : getPodcastTranscriptionFailureNotice(job)),
                tone: "warning",
                dedupeKey: `podcast-transcription-failed:${episodeId}:${job?.id || "current"}`,
              });
            }
            return;
          }

          jobId = job?.id ?? jobId;
        } catch (pollError) {
          if (!isCurrent()) return;
          reportMobileActionFailure(pollError, {
            operation: "podcast.transcription.status_poll",
            severity: "warning",
          });
        }
        // Give the immediate status check a chance to supersede the queue receipt.
        if (
          status === "pending" &&
          queuedMessage &&
          queuedNoticeId === undefined &&
          isSurfaceCurrent()
        ) {
          queuedNoticeId = showNativeNotice({
            message: queuedMessage,
            tone: "success",
          });
        }
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
    },
    [
      feedId,
      onTranscriptStatusPolled,
      podcastScopeKey,
      router,
      upsertEpisodeTranscriptStatus,
    ],
  );

  useEffect(() => {
    if (!watchDownloadedTranscripts || !podcastScopeKey) return;
    for (const { episode, scopeId } of Object.values(downloadMap)) {
      if (scopeId !== podcastScopeKey) continue;
      const status = resolveTranscriptStatus(episode.transcript_status);
      if (!isBusy(status)) continue;
      const request = claimTranscriptRequest(podcastScopeKey, episode.id);
      if (!request) continue;
      void trackTranscript({
        episode,
        status,
        isCurrent: request.isCurrent,
        isSurfaceCurrent: () => false,
      }).finally(request.release);
    }
  }, [
    downloadMap,
    podcastScopeKey,
    trackTranscript,
    watchDownloadedTranscripts,
  ]);

  const openIntensiveListening = useCallback(
    async (episode: PodcastEpisode) => {
      const actionEpisodeId = episode.id;
      const request = claimTranscriptRequest(podcastScopeKey, actionEpisodeId);
      if (!request) return;

      const actionFocusVersion = focusVersion.current;
      const isSurfaceMounted = () =>
        request.isCurrent() &&
        mounted.current &&
        isStillActive(actionEpisodeId);
      const isSurfaceCurrent = () =>
        isSurfaceMounted() && focusVersion.current === actionFocusVersion;
      const publishStatus = (status: TranscriptStatus) => {
        saveDownloadedTranscriptStatus(
          podcastScopeKey,
          actionEpisodeId,
          status,
        );
        if (isSurfaceCurrent()) {
          upsertEpisodeTranscriptStatus?.(actionEpisodeId, status);
        }
      };
      let polling = false;
      let starting = false;
      const followJob = (
        status: TranscriptStatus,
        jobId?: string,
        activityRef?: TranscriptActivity,
        queuedMessage?: MessageDescriptor,
      ) => {
        polling = true;
        void trackTranscript({
          episode,
          status,
          jobId,
          activityRef,
          queuedMessage,
          isCurrent: request.isCurrent,
          isSurfaceCurrent,
        }).finally(request.release);
      };

      try {
        const downloadedEpisode = getScopedPodcastDownload(
          useDownloadStore.getState().downloads,
          actionEpisodeId,
          podcastScopeKey,
        )?.episode;
        const savedStatus = resolveTranscriptStatus(
          downloadedEpisode?.transcript_status,
        );
        const localStatus = resolveTranscriptStatus(
          transcriptStatusByEpisodeId?.[actionEpisodeId] ||
            episode.transcript_status,
        );
        let status = savedStatus === "none" ? localStatus : savedStatus;
        let jobId: string | undefined;
        if (status !== "completed") {
          try {
            const job =
              await podcastApi.getCurrentTranscriptionJob(actionEpisodeId);
            if (!request.isCurrent()) return;

            if (job) {
              status = resolveJobStatus(job.status);
              jobId = job.id;
            } else {
              const items = await podcastApi.getEpisodesBatch([
                actionEpisodeId,
              ]);
              if (!request.isCurrent()) return;
              const canonical = resolveTranscriptStatus(
                items?.[0]?.episode?.transcript_status,
              );
              if (canonical !== "none" || !isBusy(status)) status = canonical;
            }
            publishStatus(status);
          } catch (statusError) {
            if (!isSurfaceCurrent()) return;
            reportMobileActionFailure(statusError, {
              operation: "podcast.transcription.resolve_action",
            });
            showNativeNotice({
              ...getPodcastTranscriptionFailureNotice(statusError),
              tone: "warning",
              dedupeKey: `podcast-transcription-status:${actionEpisodeId}`,
            });
            return;
          }
        }

        const action = getPodcastTranscriptAction(status);
        if (action.kind === "wait") {
          if (isSurfaceCurrent()) {
            showNativeNotice({
              message: describeMessage(
                action.status === "pending"
                  ? "podcast:transcription.queuedTitle"
                  : "podcast:transcription.processingNotice",
              ),
              tone: "info",
            });
          }
          followJob(action.status, jobId);
          return;
        }

        if (!isSurfaceCurrent()) return;

        if (action.kind === "open") {
          router.push(
            mobileRoutes.unifiedPlayer("podcast", actionEpisodeId) as never,
          );
          return;
        }

        if (!podcastScopeKey) {
          showNativeNotice({
            title: describeMessage(
              "podcast:transcription.preparingAccountTitle",
            ),
            message: describeMessage(
              "podcast:transcription.preparingAccountMessage",
            ),
            tone: "info",
          });
          return;
        }

        const unavailable = () => {
          showNativeNotice({
            message: describeMessage("errors:transcription.unavailableTitle"),
            tone: "warning",
          });
        };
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
              message: describeMessage(
                "podcast:transcription.downloadInProgressTitle",
              ),
              singleLine: true,
              tone: "info",
            });
            return;
          }
          if (startRequirement === "download-first") {
            showNativeNotice({
              message: describeMessage(
                "podcast:transcription.downloadingTitle",
              ),
              singleLine: true,
              tone: "info",
            });
            await downloadService.downloadEpisode(episode);
            if (!isSurfaceCurrent()) {
              return;
            }
            // A long download can outlive the upload offer. Never silently
            // substitute a different input for this explicit request.
            const currentInput = mobileInput(await ensureClientCapabilities());
            if (!isSurfaceCurrent()) return;
            if (currentInput !== "mobile_upload") {
              unavailable();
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

          return refreshCapabilitiesOnRejection(
            podcastApi.startMobileTranscriptionJob(
              actionEpisodeId,
              { fileUri: transcriptionFile.uri, force: action.force },
              nativeMultipartFetch,
            ),
          );
        };

        starting = true;
        onStartingChange?.(true);
        const input = mobileInput(await ensureClientCapabilities());
        if (!isSurfaceCurrent()) return;
        if (!input) {
          unavailable();
          return;
        }
        const publisherUrl = input === "publisher_url";
        const response = publisherUrl
          ? await refreshCapabilitiesOnRejection(
              podcastApi.startTranscriptionJob(actionEpisodeId, {
                force: action.force,
                executor: "publisher_url",
              }),
            )
          : await startFromDownload();
        if (!response || !request.isCurrent()) return;

        // Admission may finish after the initiating screen was left. Store the
        // receipt for this account even then; route effects still require focus.
        const nextStatus = resolveJobStatus(response.status);
        const activityRef: TranscriptActivity = {
          taskId: `podcast-transcription:${
            response.job_id || `mobile:${podcastScopeKey}:${actionEpisodeId}`
          }`,
          platform: "mobile",
          sourceId: "mobile:podcast-transcription",
          resource: {
            type: "podcast_episode",
            id: String(actionEpisodeId),
            title: episode.title,
            sourceId: feedId === undefined ? undefined : String(feedId),
          },
        };
        podcastTaskActivity.transcriptionStarted({
          ...activityRef,
          operation: action.force ? "retranscribe" : "transcribe",
          executor: publisherUrl ? "server" : "mobile_upload",
          stage: nextStatus === "processing" ? "transcribing" : "queued",
        });
        publishStatus(nextStatus);
        if (isSurfaceCurrent()) onTranscriptStatusPolled?.();

        if (nextStatus === "completed") {
          podcastTaskActivity.transcriptionCompleted(activityRef);
          if (isSurfaceCurrent()) {
            router.push(
              mobileRoutes.unifiedPlayer("podcast", actionEpisodeId) as never,
            );
          }
        } else if (nextStatus === "failed") {
          reportMobileActionFailure(response, {
            operation: "podcast.transcription.start",
          });
          podcastTaskActivity.transcriptionFailed({
            ...activityRef,
            errorCode: "transcription_failed",
          });
          if (isSurfaceCurrent()) {
            showNativeNotice({
              ...getPodcastTranscriptionFailureNotice(response),
              tone: "warning",
              dedupeKey: `podcast-transcription-failed:${actionEpisodeId}:${response.job_id || "start"}`,
            });
          }
        } else if (isBusy(nextStatus)) {
          const message = describeMessage(
            nextStatus === "processing"
              ? "podcast:transcription.startedNotice"
              : action.kind === "retry"
                ? "podcast:transcription.retryQueuedTitle"
                : "podcast:transcription.queuedTitle",
          );
          const acceptedJobId = response.job_id || undefined;
          const queuedMessage =
            nextStatus === "pending" && acceptedJobId ? message : undefined;
          if (!queuedMessage && isSurfaceCurrent()) {
            showNativeNotice({ message, tone: "success" });
          }
          followJob(nextStatus, acceptedJobId, activityRef, queuedMessage);
        }
      } catch (error) {
        if (!isSurfaceCurrent()) return;
        reportMobileActionFailure(error, {
          operation: "podcast.transcription.start",
        });
        showNativeNotice({
          ...getPodcastTranscriptionFailureNotice(error),
          tone: "warning",
          dedupeKey: `podcast-transcription-failed:${actionEpisodeId}:start`,
        });
      } finally {
        if (!polling) request.release();
        if (starting && isSurfaceMounted()) onStartingChange?.(false);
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
      trackTranscript,
      router,
      transcriptStatusByEpisodeId,
      upsertEpisodeTranscriptStatus,
    ],
  );

  return {
    canTranscribe,
    openIntensiveListening,
  };
}

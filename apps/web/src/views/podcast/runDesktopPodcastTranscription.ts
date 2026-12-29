import {
  ApiError,
  authService,
  podcastApi,
  runWithRequestDeadline,
  type ClientCapabilities,
} from "@noquitlingo/api";
import {
  ensureClientCapabilities,
  refreshCapabilitiesOnRejection,
  useClientCapabilities,
} from "@noquitlingo/shared/client-policy";
import {
  getPodcastBackgroundTasks,
  podcastTaskActivity,
  removePodcastBackgroundTask,
  type PodcastBackgroundTaskActivity,
} from "@noquitlingo/shared/current-activity";
import { isConnectedOnlyDesktop } from "../../utils/desktopCapabilities";
import { getPodcastDevicePreferences } from "../../utils/devicePodcast";
import { getDesktopPodcastTranscription } from "../../utils/desktopBridge";
import { runPodcastDeviceTranscription } from "./podcastDeviceTranscription";
import { subscribeAuthSessionScope } from "../../api/auth";
import { getActivityPlatform } from "../../currentActivity/platform";
import {
  getPodcastTranscriptionJob,
  startPodcastTranscriptionJob,
  type StartPodcastTranscriptionJobResponse,
} from "../../api/podcast";
import { getWebClientCache } from "../../lib/webClientCache";
import { resolveTranscriptStatus } from "../../components/podcast/transcriptStatus";
import {
  assertPodcastLocalTranscriptionCanPersist,
  runPodcastLocalTranscriptionFlow,
  type PodcastLocalTranscriptionStage,
} from "./runPodcastLocalTranscriptionFlow";
import {
  forgetDesktopLocalTranscriptionJob,
  rememberDesktopLocalTranscriptionJob,
} from "./podcastTranscriptionJobs";

function desktopExecutor(
  localOnly: boolean,
  capabilities: ClientCapabilities | null | undefined,
) {
  if (localOnly) return isConnectedOnlyDesktop() ? null : "desktop_local";
  const feature = capabilities?.features.podcast_transcription;
  if (feature?.state !== "available") return null;
  const executor = feature.desktop_executor;
  if (executor === "server") return executor;
  // Without a local backend, Windows can use the same publisher job as Mobile.
  if (isConnectedOnlyDesktop())
    return feature.mobile_input === "publisher_url" ? "server" : null;
  return executor === "desktop_local" ? executor : null;
}

export function useDesktopPodcastTranscriptionAvailable(
  localOnly: boolean,
  device: boolean,
) {
  const capabilities = useClientCapabilities(!localOnly);
  if (device) {
    // A missing server route is not a restriction on the installed engine.
    return Boolean(
      !localOnly &&
      !authService.hasHostLocalSubject() &&
      authService.getSessionScope() &&
      getDesktopPodcastTranscription() &&
      capabilities?.features.podcast_transcription?.state !== "locked",
    );
  }
  return desktopExecutor(localOnly, capabilities) !== null;
}

const active = new Map<number, () => boolean>();
const POLL_INTERVAL_MS = 2_000;

export type DesktopTranscriptionExecutor =
  "publisher_url" | "desktop_local" | "device";

export type TranscriptionInput = Omit<
  Parameters<typeof runPodcastLocalTranscriptionFlow>[0],
  "jobId" | "ensureDownloaded" | "onStage"
> & {
  onStage?: (stage: PodcastLocalTranscriptionStage, device?: string) => void;
  ensureDownloaded: (signal?: AbortSignal) => Promise<void>;
  force: boolean;
  localOnly: boolean;
  isSurfaceCurrent: () => boolean;
  onAccepted: (executor: DesktopTranscriptionExecutor) => void;
  expectedProvider?: "cloud" | "device";
};

async function trackPublisherTranscription(
  response: StartPodcastTranscriptionJobResponse,
  { episodeId, activity, isSurfaceCurrent, onStage }: TranscriptionInput,
  isCurrent: () => boolean,
) {
  const jobId = response.job_id;
  const task = jobId
    ? {
        taskId: `podcast-transcription:${jobId}`,
        platform: getActivityPlatform(),
        sourceId: "web:podcast-publisher-transcription",
        resource: activity?.resource ?? {
          type: "podcast_episode" as const,
          id: String(episodeId),
          title: activity?.episodeTitle,
        },
      }
    : null;
  let ownedTask: PodcastBackgroundTaskActivity | undefined;
  const removeActivity = () => {
    if (ownedTask && getPodcastBackgroundTasks().includes(ownedTask))
      removePodcastBackgroundTask(ownedTask.id);
  };
  const unsubscribe = subscribeAuthSessionScope(removeActivity);
  let publishedStatus: string | undefined;
  let status = resolveTranscriptStatus(response.status);
  let errorCode: string | null | undefined;
  let failures = 0;
  const operation = activity?.operation ?? "transcribe";
  try {
    while (isCurrent()) {
      if (status === "completed") {
        if (task) podcastTaskActivity.transcriptionCompleted(task);
        return true;
      }
      if (status === "failed") {
        const code = errorCode ?? "transcription_failed";
        if (task)
          podcastTaskActivity.transcriptionFailed({ ...task, errorCode: code });
        throw new ApiError(502, "Podcast transcription failed.", undefined, {
          code,
          params: {},
          retryable: false,
        });
      }
      if (publishedStatus !== status) {
        const stage = status === "processing" ? "transcribing" : "queued";
        if (task) {
          if (ownedTask)
            ownedTask = podcastTaskActivity.transcriptionStage({
              ...task,
              operation,
              stage,
            });
          else {
            podcastTaskActivity.transcriptionStarted({
              ...task,
              operation,
              stage,
              executor: "server",
            });
            ownedTask = getPodcastBackgroundTasks().find(
              ({ id }) => id === task.taskId,
            );
          }
        }
        publishedStatus = status;
        if (stage === "transcribing" && isSurfaceCurrent()) onStage?.(stage);
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
      if (!isCurrent()) return false;
      try {
        const update = await runWithRequestDeadline(async (signal) => {
          if (jobId) {
            const job = await getPodcastTranscriptionJob(jobId, signal);
            if (job.id !== jobId || job.episode_id !== episodeId)
              throw new Error("Unexpected podcast transcription job.");
            return { status: job.status, errorCode: job.error_code };
          }
          // A job started by another account has no job ID available to this account.
          const [item] = await podcastApi.getEpisodesBatch([episodeId], {
            signal,
          });
          return { status: item?.episode.transcript_status, errorCode: null };
        }, 15_000);
        if (!isCurrent()) return false;
        const nextStatus = ["cancelled", "interrupted"].includes(
          update.status ?? "",
        )
          ? "failed"
          : resolveTranscriptStatus(update.status);
        if (nextStatus === "none")
          throw new Error("Podcast transcription status unavailable.");
        status = nextStatus;
        errorCode = update.errorCode;
        failures = 0;
      } catch (error) {
        if (!isCurrent()) return false;
        failures += 1;
        if (
          (error instanceof ApiError &&
            [401, 403, 404].includes(error.status)) ||
          failures >= 3
        )
          throw error;
      }
    }
    return false;
  } finally {
    unsubscribe();
    removeActivity();
  }
}

export async function runDesktopPodcastTranscription(
  input: TranscriptionInput,
) {
  const { episodeId, force, isSurfaceCurrent, localOnly, onAccepted } = input;
  if (active.get(episodeId)?.()) return false;
  const preferences = getPodcastDevicePreferences();
  // A connected-account preference does not change the Local-Only executor.
  const device = !localOnly && preferences.provider === "device";
  if (
    input.expectedProvider &&
    input.expectedProvider !== (device ? "device" : "cloud")
  )
    return false;
  const isCurrent = device
    ? authService.captureLocalAdmissionGuard()
    : authService.captureRuntimeGuard();
  active.set(episodeId, isCurrent);
  try {
    if (device)
      return await runPodcastDeviceTranscription(input, preferences, isCurrent);
    const executor = desktopExecutor(
      localOnly,
      localOnly ? null : await ensureClientCapabilities(),
    );
    if (!isCurrent() || !isSurfaceCurrent()) return false;
    if (!executor) {
      throw new ApiError(503, "Podcast transcription is unavailable.");
    }
    const publisher = executor === "server";
    if (!publisher) await assertPodcastLocalTranscriptionCanPersist();
    if (!isCurrent() || !isSurfaceCurrent()) return false;
    const job = startPodcastTranscriptionJob(episodeId, {
      force,
      executor: publisher ? "publisher_url" : "desktop_local",
    });
    const response = await (localOnly
      ? job
      : refreshCapabilitiesOnRejection(job));
    if (!isCurrent()) return false;
    if (publisher) {
      const cache = getWebClientCache();
      const admission = cache.getAdmission();
      if (isSurfaceCurrent()) onAccepted("publisher_url");
      try {
        return await trackPublisherTranscription(response, input, isCurrent);
      } finally {
        if (
          isCurrent() &&
          admission.scope &&
          cache.getAdmission() === admission
        )
          void cache.refreshScope(admission.scope, [
            "podcast-catalog",
            "player-core",
          ]);
      }
    }
    const jobId = response.job_id;
    rememberDesktopLocalTranscriptionJob(jobId, { episodeId });
    if (!isSurfaceCurrent()) return false;
    onAccepted("desktop_local");
    try {
      await runPodcastLocalTranscriptionFlow({ ...input, jobId });
    } catch (error) {
      forgetDesktopLocalTranscriptionJob(jobId);
      throw error;
    }
    return isCurrent();
  } finally {
    if (active.get(episodeId) === isCurrent) active.delete(episodeId);
  }
}

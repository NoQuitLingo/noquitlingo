import { authService } from "@noquitlingo/api";
import { getClientCapabilitiesSnapshot } from "@noquitlingo/shared/client-policy";
import {
  getPodcastBackgroundTasks,
  podcastTaskActivity,
  removePodcastBackgroundTask,
} from "@noquitlingo/shared/current-activity";
import { getActivityPlatform } from "../../currentActivity/platform";
import { resolveDesktopExportedAudioForPlayback } from "../../utils/desktopAudioLibrary";
import { getDesktopPodcastTranscription } from "../../utils/desktopBridge";
import type { PodcastDevicePreferences } from "../../utils/devicePodcast";
import type { TranscriptionInput } from "./runDesktopPodcastTranscription";

const sourceId = "web:podcast-device-transcription";
const listeners = new Set<() => void>();

// Only the cancellation handle lives here. The Podcast task registry owns the
// ongoing state, including when the initiating route is no longer mounted.
let currentRequest: { id: string; cancel: () => Promise<void> } | undefined;

export function getPodcastDeviceTask() {
  return getPodcastBackgroundTasks().find((task) => task.sourceId === sourceId);
}

export async function cancelPodcastDeviceTranscription(requestId: string) {
  if (currentRequest?.id === requestId) await currentRequest.cancel();
}

export function subscribePrivatePodcastTranscripts(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notifyChanged() {
  for (const listener of listeners) listener();
}

export async function removePrivatePodcastTranscript(
  scope: string,
  episodeId: number,
) {
  const api = getDesktopPodcastTranscription();
  const current = authService.captureLocalAdmissionGuard();
  if (
    !api ||
    authService.hasHostLocalSubject() ||
    !(await authService.getVerifiedLocalSubject(scope)) ||
    !current()
  )
    throw new Error();
  await api.removeTranscript(scope, episodeId);
  if (current()) notifyChanged();
}

export class PodcastModelNotInstalledError extends Error {}

function restricted() {
  return (
    getClientCapabilitiesSnapshot()?.features.podcast_transcription?.state ===
    "locked"
  );
}

/** This is not the server's desktop_local executor. Only IDs cross the IPC
 * boundary; main validates the exact indexed copy and commits the private result. */
export async function runPodcastDeviceTranscription(
  input: TranscriptionInput,
  { model, hardware }: PodcastDevicePreferences,
  current: () => boolean,
) {
  const { episodeId, activity, isSurfaceCurrent } = input;
  const api = getDesktopPodcastTranscription();
  const scope = authService.getSessionScope();
  if (
    !api ||
    !scope ||
    input.localOnly ||
    authService.hasHostLocalSubject() ||
    restricted() ||
    !(await authService.getVerifiedLocalSubject(scope))
  )
    throw new Error();
  if (!current() || !isSurfaceCurrent()) return false;
  const models = await api.models();
  if (!current() || !isSurfaceCurrent()) return false;
  if (!model || !models.some((item) => item.id === model && item.installed))
    throw new PodcastModelNotInstalledError();
  if (currentRequest || restricted()) throw new Error();

  const requestId = crypto.randomUUID();
  const task = {
    taskId: requestId,
    platform: getActivityPlatform(),
    sourceId,
    resource: activity?.resource ?? {
      type: "podcast_episode" as const,
      id: String(episodeId),
      title: activity?.episodeTitle,
    },
    operation: activity?.operation ?? "transcribe",
  };
  const download = new AbortController();
  let cancelled = false;
  let started = false;
  const cancel = async () => {
    if (cancelled) return;
    cancelled = true;
    try {
      if (started) await api.cancel(requestId);
      else download.abort();
    } catch (error) {
      cancelled = false;
      throw error;
    }
  };
  currentRequest = { id: requestId, cancel };
  const retire = authService.subscribeRuntimeRetirement(() => {
    if (current()) return;
    removePodcastBackgroundTask(requestId);
    if (currentRequest?.id === requestId) currentRequest = undefined;
    void cancel().catch(() => {});
  });
  let unsubscribe: (() => void) | undefined;
  let completed = false;
  try {
    podcastTaskActivity.transcriptionStarted({ ...task, stage: "queued" });
    input.onAccepted("device");
    let audio = await resolveDesktopExportedAudioForPlayback(episodeId);
    if (!current() || cancelled) return false;
    if (!audio && input.needsDownload) {
      podcastTaskActivity.transcriptionStage({ ...task, stage: "downloading" });
      if (isSurfaceCurrent()) input.onStage?.("downloading");
      await input.ensureDownloaded(download.signal);
      if (!current() || cancelled) return false;
      // The download owner also resolves after cancellation or failure.
      audio = await resolveDesktopExportedAudioForPlayback(episodeId);
    }
    if (!current() || cancelled) return false;
    if (!audio || restricted()) throw new Error();
    unsubscribe = api.subscribe((progress) => {
      if (
        progress.type !== "job" ||
        progress.requestId !== requestId ||
        currentRequest?.id !== requestId ||
        !current() ||
        cancelled
      )
        return;
      const stage = progress.stage === "loading" ? "queued" : progress.stage;
      podcastTaskActivity.transcriptionStage({ ...task, stage });
      if (isSurfaceCurrent() && stage !== "queued") {
        if (progress.device) input.onStage?.(stage, progress.device);
        else input.onStage?.(stage);
      }
    });
    started = true;
    await api.start({ scope, episodeId, requestId, model, hardware });
    if (!current() || cancelled) return false;
    completed = true;
    return true;
  } catch {
    if (!current() || cancelled) return false;
    // Native errors can contain local paths. Never report them to telemetry.
    throw new Error();
  } finally {
    unsubscribe?.();
    retire();
    if (currentRequest?.id === requestId) currentRequest = undefined;
    // A failed replacement can also mean the underlying copy changed.
    if (current()) notifyChanged();
    if (!current()) removePodcastBackgroundTask(requestId);
    else if (completed) podcastTaskActivity.transcriptionCompleted(task);
    else
      podcastTaskActivity.transcriptionFailed({
        ...task,
        errorCode: cancelled
          ? "transcription_cancelled"
          : "transcription_failed",
      });
  }
}

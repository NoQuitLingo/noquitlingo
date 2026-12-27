import {
  podcastTaskActivity,
  type ActivityPlatform,
  type ActivityResourceRef,
} from "@noquitlingo/shared/current-activity";
import { isConnectedOnlyDesktop } from "../../utils/desktopCapabilities";
import { getActivityPlatform } from "../../currentActivity/platform";
import {
  getDesktopRuntimeInfo,
  isDesktopRuntime,
} from "../../utils/desktopBridge";
import {
  failPodcastTranscriptionJob,
  saveTranscriptionResult,
} from "../../api/podcast";
import { resolveTranscriptLocalFilePath } from "./resolveTranscriptLocalFilePath";
import {
  forgetDesktopLocalTranscriptionJob,
  getDesktopLocalTranscriptionJobRecords,
  rememberDesktopLocalTranscriptionJob,
} from "./podcastTranscriptionJobs";
import {
  applyPodcastPlaybackAudioRepair,
  type PodcastPlaybackAudioRepair,
} from "./applyPodcastPlaybackAudioRepair";

const LOCAL_TRANSCRIPTION_POLL_INTERVAL_MS = 1500;
const FFMPEG_RECOVERY_REQUIRED_CODE = "ffmpeg_required_for_audio_recovery";
const FFMPEG_PLAYBACK_REPAIR_REQUIRED_CODE =
  "ffmpeg_required_for_playback_repair";
const TRANSCRIPTION_RUNTIME_UNAVAILABLE_CODE =
  "transcription_runtime_unavailable";
const TRANSCRIPTION_RUNTIME_UNAVAILABLE_MESSAGE =
  "Local transcription isn't installed on this device. Install the local ASR dependencies or configure a transcription worker, restart NoQuitLingo, and retry.";
const FFMPEG_INSTALL_GUIDANCE =
  "Install FFmpeg on this device, restart NoQuitLingo, and retry transcription. Windows: winget install --id Gyan.FFmpeg -e; Ubuntu/Debian: sudo apt install ffmpeg; macOS: brew install ffmpeg.";
const FFMPEG_RECOVERY_REQUIRED_MESSAGE = `This audio contains decode errors that require FFmpeg. ${FFMPEG_INSTALL_GUIDANCE}`;
const FFMPEG_PLAYBACK_REPAIR_REQUIRED_MESSAGE = `This audio has an inconsistent playback timeline or decode errors and requires FFmpeg repair. ${FFMPEG_INSTALL_GUIDANCE}`;

class PodcastLocalTranscriptionError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = "PodcastLocalTranscriptionError";
  }
}

function createPodcastLocalTranscriptionError(
  code: string | undefined,
  fallbackMessage: string | undefined,
): PodcastLocalTranscriptionError {
  let message =
    fallbackMessage || "Couldn't generate transcript from local audio.";
  if (code === TRANSCRIPTION_RUNTIME_UNAVAILABLE_CODE) {
    message = TRANSCRIPTION_RUNTIME_UNAVAILABLE_MESSAGE;
  } else if (code === FFMPEG_RECOVERY_REQUIRED_CODE) {
    message = FFMPEG_RECOVERY_REQUIRED_MESSAGE;
  } else if (code === FFMPEG_PLAYBACK_REPAIR_REQUIRED_CODE) {
    message = FFMPEG_PLAYBACK_REPAIR_REQUIRED_MESSAGE;
  }
  return new PodcastLocalTranscriptionError(message, code);
}

export type PodcastLocalTranscriptionStage =
  "downloading" | "transcribing" | "saving";

export interface PodcastLocalTranscriptionResult {
  fullText: string;
  segments: Record<string, unknown>[];
  playbackAudioRepair?: PodcastPlaybackAudioRepair;
}

interface RunPodcastLocalTranscriptionFlowInput {
  episodeId: number;
  jobId?: string | null;
  needsDownload: boolean;
  ensureDownloaded: () => Promise<void>;
  resolveLocalFilePath?: (episodeId: number) => Promise<string | null>;
  runLocalTranscription?: (
    localFilePath: string,
    transcriptionRemoteUrl?: string,
  ) => Promise<PodcastLocalTranscriptionResult>;
  saveTranscriptionResult?: (payload: {
    episodeId: number;
    jobId?: string | null;
    fullText: string;
    segments: Record<string, unknown>[];
  }) => Promise<unknown>;
  onStage?: (stage: PodcastLocalTranscriptionStage) => void;
  transcriptionRemoteUrl?: string;
  activity?: {
    sourceId?: string;
    platform?: ActivityPlatform;
    resource?: ActivityResourceRef;
    episodeTitle?: string;
    operation?: "transcribe" | "retranscribe";
  };
}

interface DesktopLocalTranscriptionContext {
  episodeId: number;
  podcastJobId?: string | null;
}

interface ResumePendingPodcastLocalTranscriptionJobsInput {
  resolveLocalFilePath?: (episodeId: number) => Promise<string | null>;
  runLocalTranscription?: (
    localFilePath: string,
    transcriptionRemoteUrl?: string,
  ) => Promise<PodcastLocalTranscriptionResult>;
  saveTranscriptionResult?: (payload: {
    episodeId: number;
    jobId?: string | null;
    fullText: string;
    segments: Record<string, unknown>[];
  }) => Promise<unknown>;
  onCompleted?: (episodeId: number) => void;
  onFailed?: (episodeId: number, error: unknown) => void;
}

const resumingLocalAsrJobIds = new Set<string>();
const activeLocalTranscriptionFlowJobIds = new Set<string>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function reportDesktopLocalTranscriptionFailure(
  jobId: string | null | undefined,
  error?: unknown,
): Promise<void> {
  if (!jobId) {
    return;
  }
  const structuredError =
    error instanceof PodcastLocalTranscriptionError && error.code
      ? { errorCode: error.code, errorMessage: error.message }
      : {};
  try {
    await failPodcastTranscriptionJob({ jobId, ...structuredError });
  } catch {
    // Preserve the local executor error when the active backend is also unreachable.
  }
}

function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "::1"
  );
}

async function resolveLocalTranscriptionRuntimeOrigin(): Promise<string> {
  const runtimeInfo = await getDesktopRuntimeInfo();
  const rawUrl = runtimeInfo?.appUrl?.trim();
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      if (isLoopbackHost(parsed.hostname)) {
        return parsed.origin;
      }
    } catch {
      // Fall back to the default desktop local backend origin.
    }
  }

  return "http://127.0.0.1:8000";
}

export async function assertPodcastLocalTranscriptionCanPersist(
  persistTranscriptionResult: unknown = saveTranscriptionResult,
): Promise<void> {
  void persistTranscriptionResult;
}

function parsePlaybackAudioRepair(
  value: unknown,
): PodcastPlaybackAudioRepair | undefined {
  if (value == null) {
    return undefined;
  }
  if (typeof value !== "object") {
    throw new Error(
      "Local transcription returned invalid repaired audio metadata.",
    );
  }

  const raw = value as Record<string, unknown>;
  const sourcePath =
    typeof raw.source_path === "string" ? raw.source_path.trim() : "";
  const repairedPath =
    typeof raw.repaired_path === "string" ? raw.repaired_path.trim() : "";
  const sourceDurationSeconds = Number(raw.source_duration_seconds);
  const repairedDurationSeconds = Number(raw.repaired_duration_seconds);
  const sourceSizeBytes = Number(raw.source_size_bytes);
  const repairedSizeBytes = Number(raw.repaired_size_bytes);
  const reason = raw.reason;
  const validReason =
    reason === "decode_error" ||
    reason === "duration_mismatch" ||
    reason === "decode_error_and_duration_mismatch";

  if (
    !sourcePath ||
    !repairedPath ||
    !Number.isFinite(sourceDurationSeconds) ||
    sourceDurationSeconds <= 0 ||
    !Number.isFinite(repairedDurationSeconds) ||
    repairedDurationSeconds <= 0 ||
    !Number.isFinite(sourceSizeBytes) ||
    sourceSizeBytes < 0 ||
    !Number.isFinite(repairedSizeBytes) ||
    repairedSizeBytes <= 0 ||
    !validReason
  ) {
    throw new Error(
      "Local transcription returned invalid repaired audio metadata.",
    );
  }

  return {
    sourcePath,
    repairedPath,
    sourceDurationSeconds,
    repairedDurationSeconds,
    reason,
    sourceSizeBytes: Math.floor(sourceSizeBytes),
    repairedSizeBytes: Math.floor(repairedSizeBytes),
  };
}

async function pollLocalTranscriptionJob(
  runtimeOrigin: string,
  jobId: string,
): Promise<PodcastLocalTranscriptionResult> {
  while (true) {
    const response = await fetch(
      `${runtimeOrigin}/api/transcribe/jobs/${jobId}`,
      {
        headers: {
          Accept: "application/json",
        },
      },
    );

    if (!response.ok) {
      throw new Error("Couldn't generate transcript from local audio.");
    }

    const payload = (await response.json()) as {
      status?: string;
      error?: string;
      error_code?: string;
      result?: {
        full_text?: string;
        segments?: Record<string, unknown>[];
        playback_audio_repair?: unknown;
      };
    };

    if (payload.status === "completed" && payload.result) {
      const playbackAudioRepair = parsePlaybackAudioRepair(
        payload.result.playback_audio_repair,
      );
      return {
        fullText: payload.result.full_text || "",
        segments: Array.isArray(payload.result.segments)
          ? payload.result.segments
          : [],
        ...(playbackAudioRepair ? { playbackAudioRepair } : {}),
      };
    }

    if (payload.status === "failed") {
      throw createPodcastLocalTranscriptionError(
        payload.error_code,
        payload.error,
      );
    }

    await sleep(LOCAL_TRANSCRIPTION_POLL_INTERVAL_MS);
  }
}

export async function runDesktopLocalTranscription(
  localFilePath: string,
  transcriptionRemoteUrl?: string,
  context?: DesktopLocalTranscriptionContext,
): Promise<PodcastLocalTranscriptionResult> {
  if (!isDesktopRuntime() || isConnectedOnlyDesktop()) {
    throw new Error(
      "Local podcast transcription requires the desktop backend.",
    );
  }

  const formData = new FormData();
  formData.append("local_file_path", localFilePath);
  formData.append("repair_playback_audio", "true");
  const remoteUrl = transcriptionRemoteUrl?.trim();
  if (remoteUrl) {
    formData.append("remote_url", remoteUrl);
  }

  const runtimeOrigin = await resolveLocalTranscriptionRuntimeOrigin();
  const submitResponse = await fetch(`${runtimeOrigin}/api/transcribe/jobs`, {
    method: "POST",
    body: formData,
  });

  if (!submitResponse.ok) {
    throw new Error("Couldn't generate transcript from local audio.");
  }

  const submitPayload = (await submitResponse.json()) as { job_id?: string };
  if (!submitPayload.job_id) {
    throw new Error("Couldn't generate transcript from local audio.");
  }

  if (context?.podcastJobId) {
    rememberDesktopLocalTranscriptionJob(context.podcastJobId, {
      episodeId: context.episodeId,
      localAsrJobId: submitPayload.job_id,
      runtimeOrigin,
    });
  }

  return pollLocalTranscriptionJob(runtimeOrigin, submitPayload.job_id);
}

export async function resumePendingPodcastLocalTranscriptionJobs({
  resolveLocalFilePath:
    resolveLocalFilePathForResume = resolveTranscriptLocalFilePath,
  runLocalTranscription = runDesktopLocalTranscription,
  saveTranscriptionResult: persistTranscriptionResult = saveTranscriptionResult,
  onCompleted,
  onFailed,
}: ResumePendingPodcastLocalTranscriptionJobsInput = {}): Promise<void> {
  const records = getDesktopLocalTranscriptionJobRecords().filter(
    (record) => record.episodeId,
  );

  await Promise.all(
    records.map(async (record) => {
      const episodeId = record.episodeId;
      const localAsrJobId = record.localAsrJobId;
      const runtimeOrigin = record.runtimeOrigin;
      if (!episodeId) {
        return;
      }

      const resumeKey = localAsrJobId || record.podcastJobId;
      if (activeLocalTranscriptionFlowJobIds.has(record.podcastJobId)) {
        return;
      }
      if (resumingLocalAsrJobIds.has(resumeKey)) {
        return;
      }

      resumingLocalAsrJobIds.add(resumeKey);
      const activityRef = {
        taskId: `podcast-transcription:${record.podcastJobId}`,
        platform: getActivityPlatform(),
        sourceId: "web:podcast-transcription-resume",
        resource: {
          type: "podcast_episode" as const,
          id: String(episodeId),
        },
      };
      podcastTaskActivity.transcriptionStarted({
        ...activityRef,
        operation: "transcribe",
        executor: "desktop_local",
        stage: localAsrJobId ? "transcribing" : "queued",
      });
      try {
        const result =
          localAsrJobId && runtimeOrigin
            ? await pollLocalTranscriptionJob(runtimeOrigin, localAsrJobId)
            : await (async () => {
                const localFilePath =
                  await resolveLocalFilePathForResume(episodeId);
                if (!localFilePath) {
                  return null;
                }
                return runLocalTranscription === runDesktopLocalTranscription
                  ? runDesktopLocalTranscription(localFilePath, undefined, {
                      episodeId,
                      podcastJobId: record.podcastJobId,
                    })
                  : runLocalTranscription(localFilePath);
              })();
        if (!result) {
          return;
        }
        if (result.playbackAudioRepair) {
          await applyPodcastPlaybackAudioRepair({
            episodeId,
            repair: result.playbackAudioRepair,
          });
        }
        podcastTaskActivity.transcriptionStage({
          ...activityRef,
          operation: "transcribe",
          stage: "saving",
        });
        await persistTranscriptionResult({
          episodeId,
          jobId: record.podcastJobId,
          fullText: result.fullText,
          segments: result.segments,
        });
        forgetDesktopLocalTranscriptionJob(record.podcastJobId);
        podcastTaskActivity.transcriptionCompleted(activityRef);
        onCompleted?.(episodeId);
      } catch (error) {
        await reportDesktopLocalTranscriptionFailure(
          record.podcastJobId,
          error,
        );
        forgetDesktopLocalTranscriptionJob(record.podcastJobId);
        podcastTaskActivity.transcriptionFailed({
          ...activityRef,
          errorCode:
            error instanceof PodcastLocalTranscriptionError
              ? error.code
              : "transcription_failed",
        });
        onFailed?.(episodeId, error);
      } finally {
        resumingLocalAsrJobIds.delete(resumeKey);
      }
    }),
  );
}

export async function runPodcastLocalTranscriptionFlow({
  episodeId,
  jobId,
  needsDownload,
  ensureDownloaded,
  resolveLocalFilePath = resolveTranscriptLocalFilePath,
  runLocalTranscription = runDesktopLocalTranscription,
  saveTranscriptionResult: persistTranscriptionResult = saveTranscriptionResult,
  onStage,
  transcriptionRemoteUrl,
  activity,
}: RunPodcastLocalTranscriptionFlowInput): Promise<PodcastLocalTranscriptionResult> {
  const activityRef = activity
    ? {
        taskId: `podcast-transcription:${jobId || episodeId}:${Date.now()}`,
        platform: activity.platform ?? getActivityPlatform(),
        sourceId: activity.sourceId ?? "web:podcast-transcription",
        resource:
          activity.resource ??
          ({
            type: "podcast_episode",
            id: String(episodeId),
            title: activity.episodeTitle,
          } satisfies ActivityResourceRef),
      }
    : null;
  if (activityRef) {
    podcastTaskActivity.transcriptionStarted({
      ...activityRef,
      operation: activity?.operation ?? "transcribe",
      executor: "desktop_local",
      stage: "queued",
    });
  }

  if (jobId) {
    activeLocalTranscriptionFlowJobIds.add(jobId);
  }

  try {
    await assertPodcastLocalTranscriptionCanPersist(persistTranscriptionResult);
    if (needsDownload) {
      if (activityRef) {
        podcastTaskActivity.transcriptionStage({
          ...activityRef,
          operation: activity?.operation ?? "transcribe",
          stage: "downloading",
        });
      }
      onStage?.("downloading");
      await ensureDownloaded();
    }

    const localFilePath = await resolveLocalFilePath(episodeId);
    if (!localFilePath) {
      throw new Error("Couldn't find downloaded audio for transcription.");
    }

    if (activityRef) {
      podcastTaskActivity.transcriptionStage({
        ...activityRef,
        operation: activity?.operation ?? "transcribe",
        stage: "transcribing",
      });
    }
    onStage?.("transcribing");
    const remoteUrl = transcriptionRemoteUrl?.trim();
    const result =
      runLocalTranscription === runDesktopLocalTranscription
        ? await runDesktopLocalTranscription(localFilePath, remoteUrl, {
            episodeId,
            podcastJobId: jobId,
          })
        : remoteUrl
          ? await runLocalTranscription(localFilePath, remoteUrl)
          : await runLocalTranscription(localFilePath);

    if (result.playbackAudioRepair) {
      await applyPodcastPlaybackAudioRepair({
        episodeId,
        repair: result.playbackAudioRepair,
      });
    }

    if (activityRef) {
      podcastTaskActivity.transcriptionStage({
        ...activityRef,
        operation: activity?.operation ?? "transcribe",
        stage: "saving",
      });
    }
    onStage?.("saving");
    await persistTranscriptionResult({
      episodeId,
      jobId,
      fullText: result.fullText,
      segments: result.segments,
    });
    forgetDesktopLocalTranscriptionJob(jobId);
    if (activityRef) {
      podcastTaskActivity.transcriptionCompleted(activityRef);
    }

    return result;
  } catch (error) {
    await reportDesktopLocalTranscriptionFailure(jobId, error);
    if (activityRef) {
      podcastTaskActivity.transcriptionFailed({
        ...activityRef,
        errorCode:
          error instanceof PodcastLocalTranscriptionError
            ? error.code
            : "transcription_failed",
      });
    }
    throw error;
  } finally {
    if (jobId) {
      activeLocalTranscriptionFlowJobIds.delete(jobId);
    }
  }
}

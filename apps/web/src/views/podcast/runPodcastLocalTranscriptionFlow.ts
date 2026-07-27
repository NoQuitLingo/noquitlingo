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

const LOCAL_TRANSCRIPTION_POLL_INTERVAL_MS = 1500;
const FFMPEG_RECOVERY_REQUIRED_CODE =
  "ffmpeg_required_for_audio_recovery";
const FFMPEG_RECOVERY_REQUIRED_MESSAGE =
  "This audio contains decode errors that require FFmpeg. Install FFmpeg, restart LumoraLingo, and retry transcription. Windows: winget install --id Gyan.FFmpeg -e; Ubuntu/Debian: sudo apt install ffmpeg; macOS: brew install ffmpeg.";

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
  const message =
    code === FFMPEG_RECOVERY_REQUIRED_CODE
      ? FFMPEG_RECOVERY_REQUIRED_MESSAGE
      : fallbackMessage || "Couldn't generate transcript from local audio.";
  return new PodcastLocalTranscriptionError(message, code);
}

export type PodcastLocalTranscriptionStage =
  | "downloading"
  | "transcribing"
  | "saving";

export interface PodcastLocalTranscriptionResult {
  fullText: string;
  segments: Record<string, unknown>[];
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
      };
    };

    if (payload.status === "completed" && payload.result) {
      return {
        fullText: payload.result.full_text || "",
        segments: Array.isArray(payload.result.segments)
          ? payload.result.segments
          : [],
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
  if (!isDesktopRuntime()) {
    throw new Error("Local podcast transcription requires desktop runtime.");
  }

  const formData = new FormData();
  formData.append("local_file_path", localFilePath);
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
  resolveLocalFilePath: resolveLocalFilePathForResume = resolveTranscriptLocalFilePath,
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
      try {
        const result =
          localAsrJobId && runtimeOrigin
            ? await pollLocalTranscriptionJob(runtimeOrigin, localAsrJobId)
            : await (async () => {
                const localFilePath = await resolveLocalFilePathForResume(episodeId);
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
        await persistTranscriptionResult({
          episodeId,
          jobId: record.podcastJobId,
          fullText: result.fullText,
          segments: result.segments,
        });
        forgetDesktopLocalTranscriptionJob(record.podcastJobId);
        onCompleted?.(episodeId);
      } catch (error) {
        await reportDesktopLocalTranscriptionFailure(
          record.podcastJobId,
          error,
        );
        forgetDesktopLocalTranscriptionJob(record.podcastJobId);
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
}: RunPodcastLocalTranscriptionFlowInput): Promise<PodcastLocalTranscriptionResult> {
  await assertPodcastLocalTranscriptionCanPersist(persistTranscriptionResult);

  if (jobId) {
    activeLocalTranscriptionFlowJobIds.add(jobId);
  }

  try {
    if (needsDownload) {
      onStage?.("downloading");
      await ensureDownloaded();
    }

    const localFilePath = await resolveLocalFilePath(episodeId);
    if (!localFilePath) {
      throw new Error("Couldn't find downloaded audio for transcription.");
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

    onStage?.("saving");
    await persistTranscriptionResult({
      episodeId,
      jobId,
      fullText: result.fullText,
      segments: result.segments,
    });
    forgetDesktopLocalTranscriptionJob(jobId);

    return result;
  } catch (error) {
    await reportDesktopLocalTranscriptionFailure(jobId, error);
    throw error;
  } finally {
    if (jobId) {
      activeLocalTranscriptionFlowJobIds.delete(jobId);
    }
  }
}

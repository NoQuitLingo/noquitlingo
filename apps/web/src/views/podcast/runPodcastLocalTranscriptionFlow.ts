import {
  getDesktopRuntimeInfo,
  isDesktopRuntime,
  readDesktopBinaryFile,
} from "../../utils/desktopBridge";
import { saveTranscriptionResult } from "../../api/podcast";
import { resolveTranscriptLocalFilePath } from "./resolveTranscriptLocalFilePath";

const LOCAL_TRANSCRIPTION_POLL_INTERVAL_MS = 1500;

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
  needsDownload: boolean;
  ensureDownloaded: () => Promise<void>;
  resolveLocalFilePath?: (episodeId: number) => Promise<string | null>;
  runLocalTranscription?: (
    localFilePath: string,
  ) => Promise<PodcastLocalTranscriptionResult>;
  saveTranscriptionResult?: (payload: {
    episodeId: number;
    fullText: string;
    segments: Record<string, unknown>[];
  }) => Promise<unknown>;
  onStage?: (stage: PodcastLocalTranscriptionStage) => void;
}

function decodeBase64ToBytes(dataBase64: string): Uint8Array {
  const raw = atob(dataBase64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    bytes[i] = raw.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
      throw new Error(
        payload.error || "Couldn't generate transcript from local audio.",
      );
    }

    await sleep(LOCAL_TRANSCRIPTION_POLL_INTERVAL_MS);
  }
}

export async function runDesktopLocalTranscription(
  localFilePath: string,
): Promise<PodcastLocalTranscriptionResult> {
  if (!isDesktopRuntime()) {
    throw new Error("Local podcast transcription requires desktop runtime.");
  }

  const binary = await readDesktopBinaryFile(localFilePath);
  if (!binary) {
    throw new Error("Couldn't generate transcript from local audio.");
  }

  const bytes = decodeBase64ToBytes(binary.dataBase64);
  const file = new File(
    [toArrayBuffer(bytes)],
    binary.fileName || "podcast-audio.mp3",
    {
      type: binary.mimeType || "audio/mpeg",
    },
  );

  const formData = new FormData();
  formData.append("file", file);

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

  return pollLocalTranscriptionJob(runtimeOrigin, submitPayload.job_id);
}

export async function runPodcastLocalTranscriptionFlow({
  episodeId,
  needsDownload,
  ensureDownloaded,
  resolveLocalFilePath = resolveTranscriptLocalFilePath,
  runLocalTranscription = runDesktopLocalTranscription,
  saveTranscriptionResult: persistTranscriptionResult = saveTranscriptionResult,
  onStage,
}: RunPodcastLocalTranscriptionFlowInput): Promise<PodcastLocalTranscriptionResult> {
  if (needsDownload) {
    onStage?.("downloading");
    await ensureDownloaded();
  }

  const localFilePath = await resolveLocalFilePath(episodeId);
  if (!localFilePath) {
    throw new Error("Couldn't find downloaded audio for transcription.");
  }

  onStage?.("transcribing");
  const result = await runLocalTranscription(localFilePath);

  onStage?.("saving");
  await persistTranscriptionResult({
    episodeId,
    fullText: result.fullText,
    segments: result.segments,
  });

  return result;
}

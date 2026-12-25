import { isConnectedOnlyDesktop } from "../../utils/desktopCapabilities";
import type { PodcastTranscriptionJobsBatchResponse } from "../../api/podcast";
import {
  isTranscriptActiveStatus,
  resolveTranscriptStatus,
} from "../../components/podcast/transcriptStatus";

const currentRendererDesktopLocalTranscriptionJobIds = new Set<string>();
const DESKTOP_LOCAL_TRANSCRIPTION_JOBS_KEY =
  "noquitlingo.podcast.desktopLocalTranscriptionJobs.v1";

export type DesktopLocalTranscriptionJobRecord = {
  podcastJobId: string;
  episodeId?: number;
  localAsrJobId?: string;
  runtimeOrigin?: string;
  updatedAt: string;
};

function readDesktopLocalTranscriptionJobMap(): Record<
  string,
  DesktopLocalTranscriptionJobRecord
> {
  // A connected-only client cannot resume a job against a local ASR URL.
  if (isConnectedOnlyDesktop() || typeof localStorage === "undefined") {
    return {};
  }
  try {
    const raw = localStorage.getItem(DESKTOP_LOCAL_TRANSCRIPTION_JOBS_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object") {
      return {};
    }

    const records: Record<string, DesktopLocalTranscriptionJobRecord> = {};
    for (const [key, value] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      if (!value || typeof value !== "object") {
        continue;
      }
      const rawRecord = value as Record<string, unknown>;
      const podcastJobId =
        typeof rawRecord.podcastJobId === "string" &&
        rawRecord.podcastJobId.trim()
          ? rawRecord.podcastJobId.trim()
          : key;
      if (!podcastJobId) {
        continue;
      }
      records[podcastJobId] = {
        podcastJobId,
        episodeId:
          typeof rawRecord.episodeId === "number" &&
          Number.isFinite(rawRecord.episodeId)
            ? rawRecord.episodeId
            : undefined,
        localAsrJobId:
          typeof rawRecord.localAsrJobId === "string" &&
          rawRecord.localAsrJobId.trim()
            ? rawRecord.localAsrJobId.trim()
            : undefined,
        runtimeOrigin:
          typeof rawRecord.runtimeOrigin === "string" &&
          rawRecord.runtimeOrigin.trim()
            ? rawRecord.runtimeOrigin.trim()
            : undefined,
        updatedAt:
          typeof rawRecord.updatedAt === "string" && rawRecord.updatedAt.trim()
            ? rawRecord.updatedAt.trim()
            : new Date().toISOString(),
      };
    }
    return records;
  } catch {
    return {};
  }
}

function writeDesktopLocalTranscriptionJobMap(
  records: Record<string, DesktopLocalTranscriptionJobRecord>,
): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  try {
    localStorage.setItem(
      DESKTOP_LOCAL_TRANSCRIPTION_JOBS_KEY,
      JSON.stringify(records),
    );
  } catch {
    // The in-memory marker still covers the current renderer when storage fails.
  }
}

export function rememberDesktopLocalTranscriptionJob(
  jobId?: string | null,
  metadata: Partial<
    Omit<DesktopLocalTranscriptionJobRecord, "podcastJobId" | "updatedAt">
  > = {},
): void {
  if (!jobId) {
    return;
  }

  currentRendererDesktopLocalTranscriptionJobIds.add(jobId);
  const records = readDesktopLocalTranscriptionJobMap();
  const previous = records[jobId];
  const episodeId = metadata.episodeId ?? previous?.episodeId;
  if (episodeId) {
    for (const [existingJobId, record] of Object.entries(records)) {
      if (existingJobId !== jobId && record.episodeId === episodeId) {
        delete records[existingJobId];
        currentRendererDesktopLocalTranscriptionJobIds.delete(existingJobId);
      }
    }
  }
  records[jobId] = {
    podcastJobId: jobId,
    episodeId,
    localAsrJobId: metadata.localAsrJobId ?? previous?.localAsrJobId,
    runtimeOrigin: metadata.runtimeOrigin ?? previous?.runtimeOrigin,
    updatedAt: new Date().toISOString(),
  };
  writeDesktopLocalTranscriptionJobMap(records);
}

export function forgetDesktopLocalTranscriptionJob(
  jobId?: string | null,
): void {
  if (!jobId) {
    return;
  }

  currentRendererDesktopLocalTranscriptionJobIds.delete(jobId);
  const records = readDesktopLocalTranscriptionJobMap();
  if (records[jobId]) {
    delete records[jobId];
    writeDesktopLocalTranscriptionJobMap(records);
  }
}

export function getDesktopLocalTranscriptionJobRecords(): DesktopLocalTranscriptionJobRecord[] {
  return Object.values(readDesktopLocalTranscriptionJobMap());
}

function hasDesktopLocalTranscriptionJob(
  jobId: string,
  status: string,
): boolean {
  if (currentRendererDesktopLocalTranscriptionJobIds.has(jobId)) {
    return true;
  }

  const record = readDesktopLocalTranscriptionJobMap()[jobId];
  if (status === "pending" && record?.episodeId) {
    return true;
  }

  return Boolean(record?.localAsrJobId) && Boolean(record?.runtimeOrigin);
}

export function mapActiveTranscriptionJobsToTranscriptStatus(
  response: Pick<PodcastTranscriptionJobsBatchResponse, "jobs">,
): Record<number, string> {
  return Object.values(response.jobs || {}).reduce<Record<number, string>>(
    (acc, job) => {
      const status = resolveTranscriptStatus(job.status);
      acc[job.episode_id] =
        job.trigger === "desktop_local" &&
        !isConnectedOnlyDesktop() &&
        (status === "pending" || status === "processing") &&
        !hasDesktopLocalTranscriptionJob(job.id, status)
          ? "failed"
          : status;
      return acc;
    },
    {},
  );
}

export function normalizeLocalOnlyTranscriptStatus<
  T extends string | null | undefined,
>(status: T): T | "failed" {
  return isTranscriptActiveStatus(resolveTranscriptStatus(status))
    ? "failed"
    : status;
}

export function resolveLocalOnlyTranscriptStatus<
  T extends string | null | undefined,
>(episodeId: number, status: T): T | "pending" | "processing" | "failed" {
  const record = getDesktopLocalTranscriptionJobRecords().find(
    (item) => item.episodeId === episodeId,
  );
  if (record?.localAsrJobId && record.runtimeOrigin) {
    return "processing";
  }
  if (record?.episodeId) {
    return "pending";
  }

  return normalizeLocalOnlyTranscriptStatus(status);
}

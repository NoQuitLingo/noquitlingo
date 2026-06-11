import type { ContentOcrJobResponse } from "./comicApi";

export const isActiveOcrJob = (job?: ContentOcrJobResponse | null) =>
  job?.status === "queued" || job?.status === "processing";

export const isEffectivelyFailedOcrJob = (job?: ContentOcrJobResponse | null) => {
  if (!job) return false;
  if (job.status === "failed") return true;
  if (job.status !== "completed") return false;
  return (
    job.total_targets > 0 &&
    job.processed_targets >= job.total_targets &&
    job.ready_targets === 0 &&
    job.no_text_targets === 0 &&
    job.failed_targets >= job.total_targets
  );
};

export const getOcrJobLabel = (
  job?: ContentOcrJobResponse | null,
  fallbackLabel: string | null = "OCR whole comic",
) => {
  if (!job) return fallbackLabel;
  if (job.status === "queued") return "OCR queued";
  if (job.status === "processing") {
    return `OCR ${Math.round(job.progress_percent || 0)}%`;
  }
  if (isEffectivelyFailedOcrJob(job)) return "OCR failed";
  if (job.status === "completed") return "OCR ready";
  if (job.status === "cancelled") return "OCR cancelled";
  return fallbackLabel;
};

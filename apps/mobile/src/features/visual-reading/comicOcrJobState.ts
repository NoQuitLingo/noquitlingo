import type { ContentOcrJobResponse } from "./comicApi";

export const isActiveOcrJob = (job?: ContentOcrJobResponse | null) =>
  job?.status === "queued" || job?.status === "processing";

export const isEffectivelyFailedOcrJob = (
  job?: ContentOcrJobResponse | null,
) => {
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

export type ComicOcrJobLabelState =
  | { kind: "whole_comic" }
  | { kind: "queued" }
  | { kind: "processing"; progressPercent: number }
  | { kind: "failed" }
  | { kind: "ready" }
  | { kind: "cancelled" };

export const getOcrJobLabelState = (
  job?: ContentOcrJobResponse | null,
  includeFallback = true,
): ComicOcrJobLabelState | null => {
  if (!job) return includeFallback ? { kind: "whole_comic" } : null;
  if (job.status === "queued") return { kind: "queued" };
  if (job.status === "processing") {
    return {
      kind: "processing",
      progressPercent: Math.max(
        0,
        Math.min(100, Math.round(job.progress_percent || 0)),
      ),
    };
  }
  if (isEffectivelyFailedOcrJob(job)) return { kind: "failed" };
  if (job.status === "completed") return { kind: "ready" };
  if (job.status === "cancelled") return { kind: "cancelled" };
  return includeFallback ? { kind: "whole_comic" } : null;
};

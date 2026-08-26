import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  getComicOcrItemJob,
  startComicOcrItemJob,
  type ContentOcrJobResponse,
} from "../visual-reading/comicApi";
import { isActiveOcrJob } from "../visual-reading/comicOcrJobState";

const OCR_JOB_POLL_INTERVAL_MS = 2_000;

type OcrJobsBySourceId = Record<string, ContentOcrJobResponse | null>;
type StartingOcrSourceIds = Record<string, boolean>;

export interface UseComicOcrItemJobsOptions {
  sourceIds: readonly string[];
}

export const useComicOcrItemJobs = ({
  sourceIds,
}: UseComicOcrItemJobsOptions) => {
  const [jobsBySourceId, setJobsBySourceId] = useState<OcrJobsBySourceId>({});
  const [startingSourceIds, setStartingSourceIds] =
    useState<StartingOcrSourceIds>({});
  const jobRequestsInFlightRef = useRef(new Set<string>());
  const startRequestsInFlightRef = useRef(new Set<string>());
  const jobsBySourceIdRef = useRef(jobsBySourceId);
  jobsBySourceIdRef.current = jobsBySourceId;

  const sourceIdKey = sourceIds.join("\n");

  const refreshJob = useCallback(
    async (sourceId: string, options?: RequestInit) => {
      if (jobRequestsInFlightRef.current.has(sourceId)) return null;
      jobRequestsInFlightRef.current.add(sourceId);
      try {
        const response = await getComicOcrItemJob(sourceId, options);
        const job = response.job ?? null;
        setJobsBySourceId((current) => ({
          ...current,
          [sourceId]: job,
        }));
        return job;
      } finally {
        jobRequestsInFlightRef.current.delete(sourceId);
      }
    },
    [],
  );

  const startJob = useCallback(async (sourceId: string) => {
    if (
      startRequestsInFlightRef.current.has(sourceId) ||
      isActiveOcrJob(jobsBySourceIdRef.current[sourceId])
    ) {
      return null;
    }

    startRequestsInFlightRef.current.add(sourceId);
    setStartingSourceIds((current) => ({ ...current, [sourceId]: true }));
    try {
      const job = await startComicOcrItemJob(sourceId);
      setJobsBySourceId((current) => ({ ...current, [sourceId]: job }));
      return job;
    } finally {
      startRequestsInFlightRef.current.delete(sourceId);
      setStartingSourceIds((current) => ({
        ...current,
        [sourceId]: false,
      }));
    }
  }, []);

  useEffect(() => {
    if (!sourceIdKey) return;

    const controller = new AbortController();
    for (const sourceId of sourceIdKey.split("\n")) {
      void refreshJob(sourceId, { signal: controller.signal }).catch(
        (error) => {
          if (error instanceof Error && error.name === "AbortError") return;
        },
      );
    }
    return () => controller.abort();
  }, [refreshJob, sourceIdKey]);

  const hasActiveJob = useMemo(
    () => Object.values(jobsBySourceId).some(isActiveOcrJob),
    [jobsBySourceId],
  );

  useEffect(() => {
    if (!hasActiveJob) return;

    const timerId = setInterval(() => {
      for (const [sourceId, job] of Object.entries(jobsBySourceId)) {
        if (isActiveOcrJob(job)) {
          void refreshJob(sourceId).catch(() => undefined);
        }
      }
    }, OCR_JOB_POLL_INTERVAL_MS);
    return () => clearInterval(timerId);
  }, [hasActiveJob, jobsBySourceId, refreshJob]);

  return {
    data: {
      jobsBySourceId,
      startingSourceIds,
    },
    actions: {
      refreshJob,
      startJob,
    },
  };
};

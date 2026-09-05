import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  getComicOcrItemJob,
  startComicOcrItemJob,
  subscribeComicOcrItemJobs,
  type ContentOcrJobResponse,
} from "../visual-reading/comicApi";
import { isActiveOcrJob } from "../visual-reading/comicOcrJobState";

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
  const [runtimeVersion, setRuntimeVersion] = useState(0);
  const jobRequestsInFlightRef = useRef(
    new Map<string, { signal?: AbortSignal | null }>(),
  );
  const startRequestsInFlightRef = useRef(new Set<string>());
  const jobsBySourceIdRef = useRef(jobsBySourceId);
  jobsBySourceIdRef.current = jobsBySourceId;
  const sourceIdKey = Array.from(new Set(sourceIds)).join("\n");
  const currentSourceIds = useMemo(
    () => new Set(sourceIdKey ? sourceIdKey.split("\n") : []),
    [sourceIdKey],
  );
  const currentSourceIdsRef = useRef(currentSourceIds);
  currentSourceIdsRef.current = currentSourceIds;

  const updateJob = useCallback(
    (sourceId: string, job: ContentOcrJobResponse | null) => {
      setJobsBySourceId((current) => {
        // Empty catalogs do not need one map clone/render for every missing job.
        if ((current[sourceId] ?? null) === job) return current;
        return { ...current, [sourceId]: job };
      });
    },
    [],
  );

  useEffect(
    () =>
      subscribeComicOcrItemJobs((event) => {
        if (event.kind === "reset") {
          setJobsBySourceId({});
          setStartingSourceIds({});
          setRuntimeVersion((version) => version + 1);
        } else if (currentSourceIdsRef.current.has(event.sourceId)) {
          updateJob(event.sourceId, event.job);
        }
      }),
    [updateJob],
  );

  const refreshJob = useCallback(
    async (sourceId: string, options?: RequestInit) => {
      const previous = jobRequestsInFlightRef.current.get(sourceId);
      if (previous && !previous.signal?.aborted) return null;
      const request = { signal: options?.signal };
      jobRequestsInFlightRef.current.set(sourceId, request);
      try {
        const response = await getComicOcrItemJob(sourceId, options);
        if (options?.signal?.aborted) return null;
        const job = response.job ?? null;
        updateJob(sourceId, job);
        return job;
      } finally {
        if (jobRequestsInFlightRef.current.get(sourceId) === request) {
          jobRequestsInFlightRef.current.delete(sourceId);
        }
      }
    },
    [updateJob],
  );

  const startJob = useCallback(
    async (sourceId: string, title?: string) => {
      if (
        startRequestsInFlightRef.current.has(sourceId) ||
        isActiveOcrJob(jobsBySourceIdRef.current[sourceId])
      )
        return null;
      startRequestsInFlightRef.current.add(sourceId);
      setStartingSourceIds((current) => ({ ...current, [sourceId]: true }));
      try {
        const job = await startComicOcrItemJob(sourceId, title);
        updateJob(sourceId, job);
        return job;
      } finally {
        startRequestsInFlightRef.current.delete(sourceId);
        setStartingSourceIds((current) => ({ ...current, [sourceId]: false }));
      }
    },
    [updateJob],
  );

  useEffect(() => {
    if (!sourceIdKey) return;
    const controller = new AbortController();
    const ids = sourceIdKey.split("\n");
    let cursor = 0;
    const worker = async () => {
      while (!controller.signal.aborted && cursor < ids.length) {
        const sourceId = ids[cursor++];
        try {
          await refreshJob(sourceId, { signal: controller.signal });
        } catch {
          // Status reads are best effort; accepted jobs retain their background
          // owner. Cancellation must stop the remaining initial-load queue.
        }
      }
    };
    for (let index = 0; index < Math.min(4, ids.length); index++) void worker();
    return () => controller.abort();
  }, [refreshJob, runtimeVersion, sourceIdKey]);

  // comicApi is the sole recurring item-job poller, including after navigation.
  // Consumers subscribe to its results rather than starting another interval.
  return {
    data: { jobsBySourceId, startingSourceIds },
    actions: { refreshJob, startJob },
  };
};

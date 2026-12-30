import { useEffect, useMemo, useRef } from "react";
import { useCacheAdmission } from "./useCacheAdmission";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import { runWithRequestDeadline } from "@noquitlingo/api";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import { CacheReadError } from "../clientCache/errors";
import { clientReadQueryMeta } from "./clientReadQueryLifecycle";

type LiveJob = { id: string; status: string };
const running = (status: string) =>
  ["pending", "queued", "processing", "running"].includes(status);

/** Jobs are live UI state, not persistent content. Never hold up the feed's
 * first render waiting for them. Completion invalidates the initiating scope. */
export function usePodcastFeedJobs({
  cache,
  request,
  episodeIds,
  queryClient,
}: {
  cache: ClientReadCache;
  request: (path: string, init: RequestInit) => Promise<Response>;
  episodeIds: readonly number[];
  queryClient?: QueryClient;
}) {
  const admission = useCacheAdmission(cache);
  const { scope, epoch } = admission;
  const idsKey = JSON.stringify([...new Set(episodeIds)].sort((a, b) => a - b));
  const ids = useMemo(() => JSON.parse(idsKey) as number[], [idsKey]);
  const completed = useRef(new Set<string>());
  const observedActive = useRef(new Set<string>());
  const query = useQuery<{
    jobs: Record<number, LiveJob>;
    availability: Record<number, boolean>;
  }>(
    {
      queryKey: ["podcast-live-feed-jobs", scope, epoch, idsKey],
      meta: clientReadQueryMeta(scope, "podcast-catalog"),
      enabled: Boolean(scope && ids.length),
      retry: false,
      gcTime: 0,
      staleTime: 0,
      refetchInterval: (state) =>
        !state.state.error &&
        Object.values(state.state.data?.jobs ?? {}).some((job) =>
          running(job.status),
        )
          ? 5_000
          : false,
      queryFn: ({ signal }) =>
        runWithRequestDeadline(
          async (signal) => {
            const jobs: Record<number, LiveJob> = {};
            const availability: Record<number, boolean> = {};
            // Sequential bounded batches; one deadline includes all body decoding.
            for (let offset = 0; offset < ids.length; offset += 100) {
              if (signal.aborted) throw new CacheReadError("unavailable");
              const batch = ids.slice(offset, offset + 100);
              const response = await request(
                "/api/podcast/transcription-jobs/batch",
                {
                  method: "POST",
                  signal,
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ episode_ids: batch }),
                },
              );
              if (!response.ok) throw new CacheReadError("unavailable");
              const body = (await response.json()) as {
                jobs?: Record<string, unknown>;
                transcripts?: Record<string, { available?: unknown }>;
              };
              if (
                !body.jobs ||
                typeof body.jobs !== "object" ||
                Array.isArray(body.jobs)
              )
                throw new CacheReadError("invalid-response");
              for (const id of batch) {
                const transcript = body.transcripts?.[id];
                if (transcript != null) {
                  if (typeof transcript.available !== "boolean")
                    throw new CacheReadError("invalid-response");
                  availability[id] = transcript.available;
                }
                const job = body.jobs[id] as
                  Record<string, unknown> | undefined;
                if (!job) continue;
                if (
                  job.episode_id !== id ||
                  typeof job.id !== "string" ||
                  typeof job.status !== "string"
                )
                  throw new CacheReadError("invalid-response");
                if (
                  [
                    "pending",
                    "queued",
                    "processing",
                    "running",
                    "completed",
                    "failed",
                    "cancelled",
                    "interrupted",
                  ].includes(job.status)
                )
                  jobs[id] = {
                    id: job.id,
                    status: ["interrupted", "cancelled"].includes(job.status)
                      ? "failed"
                      : job.status,
                  };
              }
            }
            return { jobs, availability };
          },
          15_000,
          signal,
        ),
    },
    queryClient,
  );
  useEffect(() => {
    completed.current.clear();
    observedActive.current.clear();
  }, [admission]);
  useEffect(() => {
    if (
      !scope ||
      cache.getAdmission() !== admission ||
      !query.data ||
      !query.isFetchedAfterMount ||
      query.error
    )
      return;
    let changed = false;
    for (const job of Object.values(query.data.jobs)) {
      if (running(job.status)) observedActive.current.add(job.id);
      if (
        job.status === "completed" &&
        observedActive.current.has(job.id) &&
        !completed.current.has(job.id)
      ) {
        completed.current.add(job.id);
        changed = true;
      }
    }
    if (changed)
      void cache.refreshScope(scope, ["podcast-catalog", "navigation"]);
  }, [
    admission,
    cache,
    scope,
    query.data,
    query.isFetchedAfterMount,
    query.error,
  ]);
  const live =
    scope && ids.length && query.isFetchedAfterMount && !query.error
      ? query.data
      : undefined;
  const statuses = useMemo(
    () =>
      live
        ? {
            ...Object.fromEntries(
              Object.entries(live.availability).map(([id, available]) => [
                id,
                available ? "completed" : "none",
              ]),
            ),
            ...Object.fromEntries(
              Object.entries(live.jobs).map(([id, job]) => [
                id,
                job.status === "completed" &&
                live.availability[Number(id)] === false
                  ? "none"
                  : job.status,
              ]),
            ),
          }
        : {},
    [live],
  );
  return {
    data: { statuses, availability: live?.availability, failure: query.error },
    actions: { retry: query.refetch },
  };
}

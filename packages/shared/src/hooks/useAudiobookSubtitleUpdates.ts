import { useCallback, useEffect, useRef, useState } from "react";
import { useCacheAdmission } from "./useCacheAdmission";
import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import {
  runWithRequestDeadline,
  subscribeApiMutations,
} from "@noquitlingo/api";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import { CacheReadError, cacheReadErrorForStatus } from "../clientCache/errors";
import { clientReadQueryMeta } from "./clientReadQueryLifecycle";

type LiveStatus = {
  revision: string;
  job: {
    id: string;
    status: "queued" | "running" | "completed" | "failed";
  } | null;
};
function projectStatus(
  value: unknown,
  sourceType: "audiobook" | "podcast",
  contentId: string,
): LiveStatus {
  let row = value as Record<string, unknown> | null;
  if (sourceType === "podcast") {
    if (!row?.jobs || typeof row.jobs !== "object" || Array.isArray(row.jobs))
      throw new CacheReadError("invalid-response");
    const transcripts = row?.transcripts as
      Record<string, { revision?: unknown; available?: unknown }> | undefined;
    if (
      !transcripts ||
      typeof transcripts !== "object" ||
      Array.isArray(transcripts)
    )
      throw new CacheReadError("invalid-response");
    const transcript = transcripts[contentId];
    if (!transcript) throw new CacheReadError("not-found");
    if (
      typeof transcript.available !== "boolean" ||
      transcript.available !== (transcript.revision !== "missing")
    )
      throw new CacheReadError("invalid-response");
    const job = (
      row?.jobs as Record<string, Record<string, unknown>> | undefined
    )?.[contentId];
    if (job && job.episode_id !== Number(contentId))
      throw new CacheReadError("invalid-response");
    row = {
      subtitle_revision: transcript.revision,
      job: job
        ? {
            id: job.id,
            status: ["interrupted", "cancelled"].includes(String(job.status))
              ? "failed"
              : job.status,
          }
        : null,
    };
  }
  if (
    !row ||
    typeof row.subtitle_revision !== "string" ||
    !(
      sourceType === "podcast"
        ? /^(missing|legacy|[a-f0-9]{64})$/
        : /^(missing|[a-f0-9]{64})$/
    ).test(row.subtitle_revision)
  )
    throw new CacheReadError("invalid-response");
  const job = row.job as Record<string, unknown> | null;
  if (
    job != null &&
    (typeof job.id !== "string" ||
      !["queued", "running", "completed", "failed"].includes(
        String(job.status),
      ))
  )
    throw new CacheReadError("invalid-response");
  return {
    revision: row.subtitle_revision,
    job:
      job == null
        ? null
        : {
            id: job.id as string,
            status: job.status as NonNullable<LiveStatus["job"]>["status"],
          },
  };
}

/** Live metadata never gates first paint or enters the persistent read cache.
 * Refresh the observing core in place; retain its old subtitles if the WAN fails. */
function useSubtitleRevisionUpdates({
  cache,
  request,
  bookId,
  track = 0,
  currentRevision,
  refreshCore,
  enabled = true,
  queryClient,
  sourceType = "audiobook",
  isCoreRefreshing = false,
}: {
  cache: ClientReadCache;
  request: (path: string, init: RequestInit) => Promise<Response>;
  bookId?: string | null;
  track?: number;
  currentRevision?: string;
  refreshCore: () => unknown;
  enabled?: boolean;
  queryClient?: QueryClient;
  sourceType?: "audiobook" | "podcast";
  isCoreRefreshing?: boolean;
}) {
  const admission = useCacheAdmission(cache);
  const { scope, epoch } = admission;
  const active = Boolean(
    enabled &&
    scope &&
    bookId &&
    Number.isSafeInteger(track) &&
    track >= 0 &&
    (sourceType !== "podcast" ||
      (/^[1-9]\d*$/.test(bookId) && Number.isSafeInteger(Number(bookId)))),
  );
  const identity = JSON.stringify([scope, epoch, sourceType, bookId, track]);
  const client = useQueryClient(queryClient);
  const denied = useRef<string | undefined>(undefined);
  const [deniedIdentity, setDeniedIdentity] = useState<string>();
  const query = useQuery<LiveStatus, CacheReadError>(
    {
      queryKey: [
        `${sourceType}-live-subtitle-status`,
        scope,
        epoch,
        bookId,
        track,
      ],
      meta: clientReadQueryMeta(scope, "player-core"),
      enabled: active && deniedIdentity !== identity,
      gcTime: 0,
      staleTime: 0,
      retry: false,
      refetchOnWindowFocus: () => denied.current !== identity,
      refetchOnReconnect: () => denied.current !== identity,
      refetchInterval: (query) =>
        denied.current !== identity &&
        !query.state.error &&
        ["queued", "running"].includes(query.state.data?.job?.status ?? "")
          ? 5_000
          : false,
      queryFn: ({ signal }) =>
        runWithRequestDeadline(
          async (signal) => {
            const response =
              sourceType === "podcast"
                ? await request("/api/podcast/transcription-jobs/batch", {
                    method: "POST",
                    signal,
                    cache: "no-store",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ episode_ids: [Number(bookId)] }),
                  })
                : await request(
                    `/api/content/audiobook/${encodeURIComponent(bookId!)}/transcription?track=${track}`,
                    { signal, cache: "no-store" },
                  );
            if (signal.aborted || cache.getAdmission() !== admission)
              throw new CacheReadError("obsolete", "runtime-fence");
            if (!response.ok) throw cacheReadErrorForStatus(response.status);
            return projectStatus(await response.json(), sourceType, bookId!);
          },
          15_000,
          signal,
        ),
    },
    queryClient,
  );
  const refreshRef = useRef(refreshCore);
  refreshRef.current = refreshCore;
  const attempted = useRef<string | undefined>(undefined);
  const observedActiveJob = useRef<string | undefined>(undefined);
  const catalogPublication = useRef<string | undefined>(undefined);
  const publishingCatalog = useRef<string | undefined>(undefined);
  const catalogObservation = useRef<
    { identity: string; data: LiveStatus; updatedAt: number } | undefined
  >(undefined);
  const { refetch } = query;
  useEffect(
    () =>
      cache.subscribe((change) => {
        if (
          change.kind === "denied" &&
          change.scope === scope &&
          (!change.domains || change.domains.includes("player-core"))
        ) {
          denied.current = identity;
          setDeniedIdentity(identity);
          void client.cancelQueries(
            {
              queryKey: [
                `${sourceType}-live-subtitle-status`,
                scope,
                epoch,
                bookId,
                track,
              ],
              exact: true,
            },
            { revert: false },
          );
        } else if (
          sourceType === "podcast" &&
          change.kind === "invalidate" &&
          change.scope === scope &&
          change.domains?.includes("podcast-catalog") &&
          publishingCatalog.current !== identity &&
          denied.current !== identity &&
          active
        )
          void refetch();
      }),
    [
      cache,
      client,
      scope,
      epoch,
      bookId,
      track,
      identity,
      sourceType,
      refetch,
      active,
    ],
  );
  useEffect(() => {
    if (!active) return;
    return subscribeApiMutations((event) => {
      if (
        cache.getAdmission() === admission &&
        denied.current !== identity &&
        event.scope === scope &&
        event.method === "POST" &&
        (sourceType === "audiobook"
          ? event.path ===
            `/api/content/audiobook/${encodeURIComponent(bookId!)}/transcribe`
          : new RegExp(
              `^/api/podcast/episode/${bookId}/(?:transcribe|transcription-job|mobile-transcription-job|transcription-result)$`,
            ).test(event.path) ||
            /^\/api\/podcast\/transcription-jobs\/[^/]+\/(?:result|failure)$/.test(
              event.path,
            ))
      )
        void refetch();
    });
  }, [admission, active, bookId, cache, identity, refetch, scope, sourceType]);
  useEffect(() => {
    if (
      !active ||
      !scope ||
      cache.getAdmission() !== admission ||
      query.error ||
      !query.isFetchedAfterMount ||
      denied.current === identity
    )
      return;
    const publication = query.data;
    if (!publication) return;
    if (currentRevision == null) return;
    const previous = catalogObservation.current;
    if (
      previous?.identity === identity &&
      previous.data === publication &&
      previous.updatedAt === query.dataUpdatedAt
    )
      return;
    // A player's currentRevision can move ahead while an earlier status snapshot
    // is still mounted. Only a newly confirmed status may invalidate catalogs.
    catalogObservation.current = {
      identity,
      data: publication,
      updatedAt: query.dataUpdatedAt,
    };
    const jobKey = publication.job
      ? JSON.stringify([identity, publication.job.id])
      : undefined;
    if (["queued", "running"].includes(publication.job?.status ?? ""))
      observedActiveJob.current = jobKey;
    const observedTerminal =
      publication.job?.status === "completed" &&
      jobKey === observedActiveJob.current;
    // Accepted commands do not imply published subtitles. Invalidate catalog
    // flags only after a new revision or an observed job's confirmed completion,
    // including when another player read already refreshed the same revision.
    if (publication.revision === currentRevision && !observedTerminal) return;
    const key = JSON.stringify([identity, publication.revision]);
    if (catalogPublication.current === key) return;
    catalogPublication.current = key;
    publishingCatalog.current = identity;
    void cache
      .refreshScope(
        scope,
        sourceType === "podcast"
          ? ["navigation", "podcast-catalog"]
          : ["navigation"],
      )
      .finally(() => {
        if (publishingCatalog.current === identity)
          publishingCatalog.current = undefined;
      });
  }, [
    active,
    admission,
    cache,
    currentRevision,
    identity,
    query.data,
    query.dataUpdatedAt,
    query.error,
    query.isFetchedAfterMount,
    scope,
    sourceType,
  ]);
  useEffect(() => {
    if (!active || cache.getAdmission() !== admission || !scope) return;
    const code =
      query.error instanceof CacheReadError ? query.error.code : null;
    if (
      code === "unauthorized" ||
      code === "forbidden" ||
      code === "not-found"
    ) {
      if (denied.current !== identity) {
        denied.current = identity;
        void cache.invalidateScope(scope, ["player-core"], code);
      }
      return;
    }
    const revision = query.data?.revision;
    if (
      !query.isFetchedAfterMount ||
      isCoreRefreshing ||
      query.error ||
      !revision ||
      currentRevision == null ||
      revision === currentRevision ||
      denied.current === identity
    )
      return;
    const key = JSON.stringify([identity, revision]);
    if (attempted.current === key) return;
    attempted.current = key;
    if (sourceType === "podcast" && revision === "missing")
      void cache.invalidateScope(scope, ["player-core"]);
    else void refreshRef.current();
  }, [
    active,
    admission,
    cache,
    scope,
    identity,
    currentRevision,
    query.data,
    query.error,
    query.isFetchedAfterMount,
    sourceType,
    isCoreRefreshing,
  ]);
  const retry = useCallback(() => {
    if (!active || cache.getAdmission() !== admission) return Promise.resolve();
    denied.current = undefined;
    setDeniedIdentity(undefined);
    attempted.current = undefined;
    return refetch({ cancelRefetch: false });
  }, [active, admission, cache, refetch]);
  return {
    data: {
      status:
        active &&
        deniedIdentity !== identity &&
        query.isFetchedAfterMount &&
        !query.error
          ? query.data?.job?.status
          : undefined,
      error: active ? query.error : null,
    },
    actions: { retry },
  };
}

export function useAudiobookSubtitleUpdates(
  options: Omit<Parameters<typeof useSubtitleRevisionUpdates>[0], "sourceType">,
) {
  return useSubtitleRevisionUpdates(options);
}

export function usePodcastSubtitleUpdates({
  episodeId,
  ...options
}: Omit<
  Parameters<typeof useSubtitleRevisionUpdates>[0],
  "sourceType" | "bookId" | "track"
> & { episodeId?: number | null }) {
  return useSubtitleRevisionUpdates({
    ...options,
    sourceType: "podcast",
    bookId: episodeId == null ? undefined : String(episodeId),
    track: 0,
  });
}

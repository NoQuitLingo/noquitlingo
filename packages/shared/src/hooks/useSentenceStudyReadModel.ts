import { useCallback, useEffect, useId, useMemo, useRef } from "react";
import { useCacheAdmission } from "./useCacheAdmission";
import { materialLanguage } from "../language/learningLanguage";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import {
  authService,
  getLocalLearningAccess,
  subscribeApiMutations,
} from "@noquitlingo/api";
import {
  createReadingBookmarkController,
  readingBookmarkIdentity,
} from "../utils/readingBookmarkController";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import type { ChapterDeliveryTransport } from "../clientCache/chapterDelivery";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import { CacheReadError } from "../clientCache/errors";
import { getPlatformAdapter } from "../platform/adapter";
import { getLocalDataRuntime } from "../localData/runtime";
import { learningSubjectResource } from "../localData/features/learning";
import {
  createReadingProgressBinding,
  type ReadingProgressBinding,
} from "../utils/readingProgressBinding";
import { readReadingProgressOutbox } from "../utils/readingProgressOutbox";
import { createReadingProgressPreparer } from "../utils/readingProgressPreparation";
import {
  readSentenceStudyProgress,
  type SentenceStudyReadyContent,
} from "../utils/loadSentenceStudyContent";
import { useReadingContentReadModel } from "./useReadingContentReadModel";
import { clientReadQueryMeta } from "./clientReadQueryLifecycle";

/** The caller mounts its interactive owner only when content, the existing
 * cursor owner and revision-bound learning evidence are ready. */
export function useSentenceStudyReadModel({
  cache,
  request,
  delivery,
  sourceId,
  locale,
  queryClient,
}: {
  cache: ClientReadCache;
  request: NavigationRequest;
  delivery?: ChapterDeliveryTransport;
  sourceId: string;
  locale: string;
  queryClient?: QueryClient;
}) {
  const admission = useCacheAdmission(cache);
  const { scope } = admission;
  const identity = useRef<{
    scope: string | null;
    binding?: ReadingProgressBinding;
    epoch: number;
  }>({ scope: null, epoch: 0 });
  if (
    scope !== identity.current.scope ||
    (scope &&
      authService.getSessionScope() === scope &&
      !identity.current.binding?.isCurrent())
  ) {
    const current = authService.captureLocalAdmissionGuard();
    identity.current = {
      scope,
      epoch: identity.current.epoch + 1,
      binding:
        scope && authService.getSessionScope() === scope
          ? createReadingProgressBinding(
              scope,
              () =>
                current() &&
                cache.getAdmission() === admission &&
                authService.getSessionScope() === scope,
            )
          : undefined,
    };
  }
  const { binding, epoch } = identity.current;
  const boundRequest = useCallback<NavigationRequest>(
    async (path, init) => {
      if (!binding?.isCurrent() || init.signal.aborted)
        throw new CacheReadError("obsolete");
      try {
        const response = await request(path, init);
        if (!binding.isCurrent() || init.signal.aborted) {
          await response.body?.cancel().catch(() => undefined);
          throw new CacheReadError("obsolete");
        }
        return response;
      } catch (error) {
        if (!binding.isCurrent() || init.signal.aborted)
          throw new CacheReadError("obsolete");
        throw error;
      }
    },
    [binding, request],
  );
  const boundDelivery = useMemo<ChapterDeliveryTransport | undefined>(
    () =>
      delivery
        ? {
            allowEmptyInitialChunk: delivery.allowEmptyInitialChunk,
            sha256: delivery.sha256
              ? async (bytes) => {
                  if (!binding?.isCurrent())
                    throw new CacheReadError("obsolete");
                  try {
                    const digest = await delivery.sha256!(bytes);
                    if (!binding.isCurrent())
                      throw new CacheReadError("obsolete");
                    return digest;
                  } catch (error) {
                    if (!binding.isCurrent())
                      throw new CacheReadError("obsolete");
                    throw error;
                  }
                }
              : undefined,
            async edgeRequest(url, init) {
              if (!binding?.isCurrent() || init.signal?.aborted)
                throw new CacheReadError("obsolete");
              try {
                const response = await delivery.edgeRequest(url, init);
                if (!binding.isCurrent() || init.signal?.aborted) {
                  await response.body?.cancel().catch(() => undefined);
                  throw new CacheReadError("obsolete");
                }
                return response;
              } catch (error) {
                if (!binding.isCurrent() || init.signal?.aborted)
                  throw new CacheReadError("obsolete");
                throw error;
              }
            },
          }
        : undefined,
    [binding, delivery],
  );
  const readPending = useCallback(
    async (
      source: { source_id: string; source_type: "epub" | "plain_text" },
      signal: AbortSignal,
    ) => {
      if (!binding?.isCurrent() || signal.aborted)
        throw new CacheReadError("obsolete");
      const storage = getPlatformAdapter()?.storage;
      if (!storage) throw new CacheReadError("unavailable");
      const pending = await readReadingProgressOutbox(
        storage,
        binding,
        source.source_type,
        source.source_id,
      );
      if (!binding.isCurrent() || signal.aborted)
        throw new CacheReadError("obsolete");
      return pending?.request ?? null;
    },
    [binding],
  );
  const reading = useReadingContentReadModel({
    cache,
    request: boundRequest,
    delivery: boundDelivery,
    sourceId,
    locale,
    queryClient,
    includeSentences: true,
    readPendingProgress: readPending,
    createBookmark: useMemo(() => {
      const storage = getPlatformAdapter()?.storage;
      if (!getLocalLearningAccess() || !binding || !storage) return undefined;
      return (
        core: import("../clientCache/resources/readingCore").ReadingCore,
      ) =>
        createReadingBookmarkController({
          storage,
          binding,
          identity: readingBookmarkIdentity(core),
          signal: new AbortController().signal,
        });
    }, [binding]),
    prepareProgress: useMemo(() => {
      const storage = getPlatformAdapter()?.storage;
      return binding && storage
        ? createReadingProgressPreparer({ storage, binding })
        : undefined;
    }, [binding]),
    enabled: Boolean(binding?.isCurrent()),
    ownerEpoch: epoch,
  });
  const owner = useId();
  const core = reading.data.core;
  const { learningLanguage } = materialLanguage(core?.metadata);
  const counters = useQuery(
    {
      queryKey: [
        "sentence-study-live-counters",
        scope,
        core?.id,
        core?.core_revision,
        learningLanguage,
        owner,
        epoch,
      ],
      meta: clientReadQueryMeta(scope, "user-state-preview"),
      enabled: Boolean(binding?.isCurrent() && reading.data.stateReady),
      networkMode: "always",
      gcTime: 0,
      staleTime: 0,
      retry: false,
      queryFn: async ({ signal }) => {
        if (!core || !binding?.isCurrent())
          throw new CacheReadError("obsolete");
        try {
          return await readSentenceStudyProgress(
            boundRequest,
            core.id,
            signal,
            String(
              core.metadata?.artifact_key ??
                core.metadata?.document_revision ??
                core.core_revision,
            ),
            false,
            learningLanguage,
          );
        } catch (error) {
          if (
            binding.isCurrent() &&
            error instanceof CacheReadError &&
            ["unauthorized", "forbidden", "not-found"].includes(error.code)
          )
            void cache.invalidateScope(
              binding.scope,
              ["reading-core"],
              error.code as "unauthorized" | "forbidden" | "not-found",
            );
          throw error;
        }
      },
    },
    queryClient,
  );
  const latest = useRef({ reading, counters });
  latest.current = { reading, counters };
  useEffect(
    () =>
      subscribeApiMutations((event) => {
        if (
          event.scope === scope &&
          binding?.isCurrent() &&
          latest.current.reading.data.stateReady &&
          /^\/api\/sentence-study\/(?:record|review-evidence)$/.test(event.path)
        )
          void latest.current.counters.refetch({ cancelRefetch: false });
      }),
    [binding, scope],
  );
  const retry = useCallback(async () => {
    if (!binding?.isCurrent()) return;
    const { reading, counters } = latest.current;
    const { core, stateReady, error } = reading.data;
    const runtime = getLocalDataRuntime(cache);
    if (
      core &&
      stateReady &&
      !error &&
      counters.isError &&
      runtime &&
      getLocalLearningAccess()
    ) {
      const language = materialLanguage(core.metadata).learningLanguage;
      const resource =
        language && learningSubjectResource("study", core.id, language);
      // Only a failed preparation is in cooldown. Do not reset the bookmark
      // for it; revision conflicts still need full chapter recovery below.
      if (resource && runtime.refreshState(resource.id) === "failed") {
        runtime.requestResourceRefresh(resource);
        await counters.refetch({ cancelRefetch: false });
        return;
      }
    }
    await reading.actions.retry();
    if (binding.isCurrent() && latest.current.reading.data.stateReady)
      await latest.current.counters.refetch({ cancelRefetch: false });
  }, [binding, cache]);
  const denied =
    counters.error instanceof CacheReadError &&
    ["unauthorized", "forbidden", "not-found"].includes(counters.error.code);
  const ready: SentenceStudyReadyContent | null =
    !denied &&
    binding?.isCurrent() &&
    reading.data.stateReady &&
    reading.data.article &&
    core &&
    counters.data
      ? {
          article: reading.data.article as SentenceStudyReadyContent["article"],
          core,
          progress: counters.data,
        }
      : null;
  return {
    data: {
      ready,
      preview: denied ? null : core,
      binding,
      error: reading.data.error ?? counters.error,
    },
    actions: { retry },
  };
}

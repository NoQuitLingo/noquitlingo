import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  sentenceStudyApi,
  isUsageErrorCode,
  type CollocationBatchFailure,
  type CollocationBatchResponse,
} from "@noquitlingo/api";
import { reportSharedActionFailure } from "../utils/actionFailureFeedback";
import type { AiFeaturePermission } from "./useAiPermissions";

const PREFETCH_DEBOUNCE_MS = 250;
const PREFETCH_BATCH_LIMIT = 5;
const FOREGROUND_BATCH_LIMIT = 10;
const MAX_OVERLOAD_RETRIES = 2;
const DEFAULT_RETRY_AFTER_MS = 1_000;
const MAX_RETRY_AFTER_MS = 5_000;
const DEFAULT_FAILURE_RETRY_AFTER_MS = 5_000;
const MAX_FAILURE_RETRY_AFTER_MS = 60_000;
// Root chunks always get one attempt; recursive legacy-503 probes share this budget.
const MAX_LEGACY_SPLIT_REQUESTS = 8;

interface ForegroundRequest {
  canGenerate: boolean;
  controller: AbortController;
  generation: number;
  hashes: Set<string>;
  key: string;
  pending: Set<string>;
  promise: Promise<void>;
}

interface PrefetchRequest {
  controller: AbortController;
  hashes: string[];
  prefetched: Set<string>;
}

/**
 * Collocation data structure returned by the API
 */
export interface Collocation {
  reasoning?: string;
  text: string;
  start_word_idx: number;
  end_word_idx: number;
  key_word?: string;
  difficulty?: 1 | 2 | 3;
  confidence?: number;
}

export interface InitialCollocationEntry {
  sentence: string;
  collocations: Collocation[];
}

export interface CollocationLoaderDiagnostics {
  initialEntryCount: number;
  foregroundRequestCount: number;
  publishWaveCount: number;
}

interface CollocationScopeState {
  key: string;
  usageDenied: boolean;
  cache: Map<string, Collocation[]>;
  retryAt: Map<string, number>;
  pending: Set<string>;
  prefetched: Set<string>;
  sentenceVersions: Map<string, number>;
  listeners: Map<string, Set<() => void>>;
  diagnostics: CollocationLoaderDiagnostics;
}

/**
 * Options for useCollocationLoader hook
 */
export interface UseCollocationLoaderOptions {
  /** Automatic extraction currently has resources only for English. */
  learningLanguage?:
    import("@noquitlingo/language-core").LearningLanguage | null;
  /** Number of sentences to prefetch ahead */
  prefetchAhead?: number;
  /** Enable/disable the loader */
  enabled?: boolean;
  /** Cache reads remain enabled when generation is off. */
  generationPermission?: Pick<AiFeaturePermission, "allowed" | "canUse">;
  /** Publish loading state updates. Disable for render-sensitive readers. */
  publishLoading?: boolean;
  /** Number of loaded sentences to publish per render update. */
  publishBatchSize?: number;
  /** Publish broad hook cache-version updates. Disable when using collocationStore subscriptions. */
  publishCacheVersion?: boolean;
  /**
   * How a changed foreground window interacts with an active request.
   * Readers should serialize because aborting a client request does not stop
   * already-started provider work on the server.
   */
  foregroundDemandPolicy?: "replace" | "serialize";
  /** Synchronously seed cache entries before render-sensitive readers mount. */
  initialEntries?: readonly InitialCollocationEntry[];
  /** Reset the cache when the owning content source or preview mode changes. */
  cacheScopeKey?: string;
  /** Publish lightweight counters for Preview diagnostics. */
  publishDiagnostics?: boolean;
}

/**
 * Return type for useCollocationLoader hook
 */
export interface UseCollocationLoaderReturn {
  /** Map of sentence hash to collocations */
  collocationsMap: Map<string, Collocation[]>;

  /** Get collocations for a sentence (returns undefined if not loaded) */
  getCollocations: (sentence: string) => Collocation[] | undefined;

  /** Load collocations for specific sentences */
  loadCollocations: (sentences: string[]) => Promise<void>;

  /** Prefetch collocations for upcoming sentences (fire-and-forget) */
  prefetchCollocations: (sentences: string[]) => void;

  /** Check if a sentence's collocations are loaded */
  isLoaded: (sentence: string) => boolean;

  /** Check if currently loading */
  isLoading: boolean;

  /** Incremented whenever cached collocation results change. */
  cacheVersion: number;

  /** Store-style API for localized sentence subscriptions. */
  collocationStore: CollocationStore;

  /** Preview-only request/publication counters. */
  diagnostics: CollocationLoaderDiagnostics;
}

export interface CollocationStore {
  getCollocations: (sentence: string) => Collocation[] | undefined;
  getSentencesSnapshot: (sentences: string[]) => string;
  subscribeSentences: (sentences: string[], listener: () => void) => () => void;
}

/**
 * Generate a simple hash for a sentence (for caching)
 */
function hashSentence(sentence: string): string {
  // Simple hash: first 50 chars + length
  return `${sentence.slice(0, 50).replace(/\s+/g, "_")}_${sentence.length}`;
}

function normalizePublishBatchSize(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return 10;
  }
  return Math.max(1, Math.floor(value));
}

function buildInitialCache(
  entries: readonly InitialCollocationEntry[] | undefined,
): Map<string, Collocation[]> {
  const cache = new Map<string, Collocation[]>();
  entries?.forEach(({ sentence, collocations }) => {
    if (!sentence?.trim()) return;
    cache.set(hashSentence(sentence), collocations);
  });
  return cache;
}

function createCollocationScopeState(
  key: string,
  entries: readonly InitialCollocationEntry[] | undefined,
): CollocationScopeState {
  const cache = buildInitialCache(entries);
  return {
    key,
    usageDenied: false,
    cache,
    retryAt: new Map(),
    pending: new Set(),
    prefetched: new Set(),
    sentenceVersions: new Map(),
    listeners: new Map(),
    diagnostics: {
      initialEntryCount: cache.size,
      foregroundRequestCount: 0,
      publishWaveCount: 0,
    },
  };
}

function waitForNextFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => resolve());
      return;
    }
    setTimeout(resolve, 0);
  });
}

function createAbortError(): Error {
  const error = new Error("Collocation request aborted");
  error.name = "AbortError";
  return error;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function getErrorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : undefined;
}

function getRetryAfterMs(error: unknown): number {
  const response =
    error && typeof error === "object"
      ? (error as { response?: Response }).response
      : undefined;
  const raw = response?.headers?.get("retry-after")?.trim();
  let baseDelayMs = DEFAULT_RETRY_AFTER_MS;

  if (raw) {
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds >= 0) {
      baseDelayMs = seconds * 1_000;
    } else {
      const retryAt = Date.parse(raw);
      if (Number.isFinite(retryAt)) {
        baseDelayMs = Math.max(0, retryAt - Date.now());
      }
    }
  }

  const jitter = 0.9 + Math.random() * 0.2;
  return Math.min(
    MAX_RETRY_AFTER_MS,
    Math.max(0, Math.round(baseDelayMs * jitter)),
  );
}

function waitForRetry(delayMs: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(createAbortError());
  if (delayMs <= 0) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    const onAbort = () => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", onAbort);
      reject(createAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function getFailureRetryAfterMs(
  failure: CollocationBatchFailure | undefined,
): number {
  const seconds = failure?.retry_after_seconds;
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) {
    return DEFAULT_FAILURE_RETRY_AFTER_MS;
  }
  return Math.min(MAX_FAILURE_RETRY_AFTER_MS, Math.round(seconds * 1_000));
}

/**
 * Hook for loading and caching collocations across different pages
 * (Reading, Audiobook, Podcast, etc.)
 *
 * Features:
 * - In-memory caching (frontend)
 * - Backend has 3-layer cache (Memory -> DB -> LLM)
 * - Prefetch support for upcoming content
 * - Viewport/time-driven loading strategies
 *
 * @example
 * ```tsx
 * const { getCollocations, loadCollocations, prefetchCollocations } = useCollocationLoader();
 *
 * // Load collocations for visible sentences
 * useEffect(() => {
 *   loadCollocations(visibleSentences);
 *   prefetchCollocations(upcomingSentences);
 * }, [visibleSentences]);
 *
 * // Use in MemoizedSentence
 * <MemoizedSentence
 *   text={sentence}
 *   collocations={getCollocations(sentence) || []}
 * />
 * ```
 */
export function useCollocationLoader(
  options: UseCollocationLoaderOptions = {},
): UseCollocationLoaderReturn {
  const {
    prefetchAhead = 5,
    enabled: requested = true,
    learningLanguage = "en",
    generationPermission,
    publishLoading = true,
    publishBatchSize,
    publishCacheVersion = true,
    foregroundDemandPolicy = "replace",
    initialEntries,
    cacheScopeKey: sourceScope = "",
    publishDiagnostics = false,
  } = options;

  const enabled = requested && learningLanguage === "en";
  const cacheScopeKey = JSON.stringify([sourceScope, learningLanguage]);
  const permissionAllowed = generationPermission?.allowed ?? true;
  const canUse = generationPermission?.canUse;
  const permissionEpochRef = useRef(0);

  // Loading state is reset synchronously with an owner-scope replacement.
  const [isLoading, setIsLoading] = useState(false);
  const [committedScope, setCommittedScope] = useState(() =>
    createCollocationScopeState(cacheScopeKey, initialEntries),
  );
  let scope = committedScope;
  if (committedScope.key !== cacheScopeKey) {
    // React discards this render and retries immediately with the new keyed
    // state, so children never observe or mutate the previous committed store.
    scope = createCollocationScopeState(cacheScopeKey, initialEntries);
    setCommittedScope(scope);
    if (isLoading) setIsLoading(false);
  }

  // Track pending requests to avoid duplicates
  const foregroundGenerationRef = useRef(0);
  const foregroundRequestRef = useRef<ForegroundRequest | null>(null);
  const mountedRef = useRef(true);
  const currentScopeRef = useRef(scope);
  currentScopeRef.current = scope;
  const loadCollocationsRef = useRef<
    (sentences: string[], cacheOnly?: boolean) => Promise<void>
  >(async () => undefined);

  // Track background prefetch requests separately. A prefetch request warms the
  // backend cache only, so it must not make foreground loads skip the sentence.
  const prefetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestPrefetchSentencesRef = useRef<string[]>([]);
  const prefetchCollocationsRef = useRef<(sentences: string[]) => void>(
    () => {},
  );
  const prefetchRequestRef = useRef<PrefetchRequest | null>(null);

  // Force re-render when cache updates - this version is used to invalidate getCollocations
  const [version, setVersion] = useState(0);
  const [, setDiagnosticsVersion] = useState(0);

  const publishDiagnosticsUpdate = useCallback(() => {
    if (publishDiagnostics && mountedRef.current) {
      setDiagnosticsVersion((current) => current + 1);
    }
  }, [publishDiagnostics]);

  /**
   * Get collocations for a sentence from cache
   * Note: depends on `version` to ensure consumers re-render when cache updates
   */
  const getCollocations = useCallback(
    (sentence: string): Collocation[] | undefined => {
      if (!enabled || !sentence) return undefined;
      const hash = hashSentence(sentence);
      return scope.cache.get(hash);
    },
    [enabled, scope, version], // version dependency ensures this updates when cache changes
  );

  const getCollocationsStable = useCallback(
    (sentence: string): Collocation[] | undefined => {
      if (!enabled || !sentence) return undefined;
      return scope.cache.get(hashSentence(sentence));
    },
    [enabled, scope],
  );

  const getSentencesSnapshot = useCallback(
    (sentences: string[]): string => {
      if (!sentences.length) return "";
      return sentences
        .map((sentence) => {
          const hash = hashSentence(sentence);
          return `${hash}:${scope.sentenceVersions.get(hash) || 0}`;
        })
        .join("|");
    },
    [scope],
  );

  const subscribeSentences = useCallback(
    (sentences: string[], listener: () => void): (() => void) => {
      const hashes = Array.from(
        new Set(sentences.filter(Boolean).map(hashSentence)),
      );
      if (!hashes.length) return () => {};

      hashes.forEach((hash) => {
        let listeners = scope.listeners.get(hash);
        if (!listeners) {
          listeners = new Set();
          scope.listeners.set(hash, listeners);
        }
        listeners.add(listener);
      });

      return () => {
        hashes.forEach((hash) => {
          const listeners = scope.listeners.get(hash);
          if (!listeners) return;
          listeners.delete(listener);
          if (listeners.size === 0) {
            scope.listeners.delete(hash);
          }
        });
      };
    },
    [scope],
  );

  const publishSentenceUpdates = useCallback(
    (hashes: string[]) => {
      const listeners = new Set<() => void>();
      hashes.forEach((hash) => {
        scope.sentenceVersions.set(
          hash,
          (scope.sentenceVersions.get(hash) || 0) + 1,
        );
        scope.listeners.get(hash)?.forEach((listener) => {
          listeners.add(listener);
        });
      });
      listeners.forEach((listener) => listener());
    },
    [scope],
  );

  // A retained chapter and bookmark can render before its live bootstrap.
  // Fill holes in the mounted store without replacing newer foreground results
  // (including an explicit empty list) or resetting the chapter's demand state.
  useLayoutEffect(() => {
    if (!enabled || !initialEntries?.length) return;
    const added: string[] = [];
    for (const [hash, collocations] of buildInitialCache(initialEntries)) {
      if (scope.cache.has(hash)) continue;
      scope.cache.set(hash, collocations);
      scope.retryAt.delete(hash);
      added.push(hash);
    }
    if (!added.length) return;
    scope.diagnostics.initialEntryCount += added.length;
    publishSentenceUpdates(added);
    if (publishCacheVersion) setVersion((current) => current + 1);
    publishDiagnosticsUpdate();
  }, [
    enabled,
    initialEntries,
    publishCacheVersion,
    publishDiagnosticsUpdate,
    publishSentenceUpdates,
    scope,
  ]);

  const cancelActivePrefetch = useCallback(() => {
    const request = prefetchRequestRef.current;
    if (!request) return;
    request.controller.abort();
    request.hashes.forEach((hash) => request.prefetched.delete(hash));
    prefetchRequestRef.current = null;
  }, []);

  /**
   * Check if a sentence's collocations are loaded
   */
  const isLoaded = useCallback(
    (sentence: string): boolean => {
      if (!enabled || !sentence) return false;
      const hash = hashSentence(sentence);
      return scope.cache.has(hash);
    },
    [enabled, scope],
  );

  /**
   * Load collocations for specific sentences
   * Uses batch API for efficiency (max 10 sentences per request)
   */
  const loadCollocations = useCallback(
    async (sentences: string[], cacheOnly = false): Promise<void> => {
      if (!enabled || scope.usageDenied || !sentences?.length) {
        return;
      }

      const seen = new Set<string>();
      const toLoad = sentences.filter((sentence) => {
        if (!sentence?.trim()) return false;
        const hash = hashSentence(sentence);
        if (seen.has(hash) || scope.cache.has(hash)) return false;
        const retryAt = scope.retryAt.get(hash);
        if (retryAt !== undefined) {
          if (retryAt > Date.now()) return false;
          scope.retryAt.delete(hash);
        }
        seen.add(hash);
        return true;
      });

      if (!toLoad.length) return;

      const canGenerate =
        !cacheOnly && permissionAllowed && (canUse?.() ?? true);
      const permissionEpoch = permissionEpochRef.current;
      const hashes = new Set(toLoad.map(hashSentence));
      const requestKey = `${scope.key}|${canGenerate}|${Array.from(hashes).sort().join("|")}`;
      const existing = foregroundRequestRef.current;
      if (existing?.key === requestKey) {
        return existing.promise;
      }

      if (existing && foregroundDemandPolicy === "serialize") {
        const queuedScope = scope;
        return existing.promise.then(() => {
          if (
            !mountedRef.current ||
            currentScopeRef.current !== queuedScope ||
            (canGenerate && permissionEpochRef.current !== permissionEpoch)
          ) {
            return;
          }
          // Re-evaluate after the active request publishes. Overlapping
          // sentences are now cache hits, so only the shifted remainder is sent.
          return loadCollocationsRef.current(sentences, !canGenerate);
        });
      }

      foregroundGenerationRef.current += 1;
      const generation = foregroundGenerationRef.current;
      if (existing) {
        existing.controller.abort();
        existing.hashes.forEach((hash) => existing.pending.delete(hash));
      }
      cancelActivePrefetch();

      if (publishLoading) {
        setIsLoading(true);
      }

      hashes.forEach((hash) => scope.pending.add(hash));
      const controller = new AbortController();

      const run = async () => {
        const legacySplitState = {
          remaining: MAX_LEGACY_SPLIT_REQUESTS,
          failedSentenceCount: 0,
        };
        const ensureActive = () => {
          if (
            controller.signal.aborted ||
            foregroundGenerationRef.current !== generation ||
            (canGenerate &&
              (permissionEpochRef.current !== permissionEpoch ||
                canUse?.() === false))
          ) {
            throw createAbortError();
          }
        };

        const markForRetry = (chunk: string[], retryAfterMs: number) => {
          const retryAt = Date.now() + retryAfterMs;
          chunk.forEach((sentence) => {
            scope.retryAt.set(hashSentence(sentence), retryAt);
          });
        };

        const requestChunk = async (
          chunk: string[],
        ): Promise<CollocationBatchResponse> => {
          let batchResult: CollocationBatchResponse | undefined;
          for (let attempt = 0; attempt <= MAX_OVERLOAD_RETRIES; attempt += 1) {
            try {
              ensureActive();
              scope.diagnostics.foregroundRequestCount += 1;
              publishDiagnosticsUpdate();
              batchResult = await sentenceStudyApi.detectCollocationsBatch(
                chunk,
                {
                  signal: controller.signal,
                  ...(!canGenerate && { cacheOnly: true }),
                },
              );
              break;
            } catch (error) {
              ensureActive();
              if (isAbortError(error)) throw createAbortError();
              if (
                isUsageErrorCode((error as { code?: unknown })?.code) ||
                getErrorStatus(error) !== 429 ||
                attempt >= MAX_OVERLOAD_RETRIES
              ) {
                throw error;
              }
              await waitForRetry(getRetryAfterMs(error), controller.signal);
            }
          }
          ensureActive();
          if (!batchResult)
            throw new Error("Collocation batch returned no result");
          return batchResult;
        };

        const publishBatchResult = async (
          chunk: string[],
          batchResult: CollocationBatchResponse,
        ) => {
          const results = batchResult.results || {};
          const failures = batchResult.failures || {};
          const publishItems = chunk.flatMap((sentence) => {
            if (!Object.prototype.hasOwnProperty.call(results, sentence)) {
              const hash = hashSentence(sentence);
              if (failures[sentence]?.retryable === false) return [];
              scope.retryAt.set(
                hash,
                Date.now() + getFailureRetryAfterMs(failures[sentence]),
              );
              return [];
            }
            return [
              {
                sentence,
                collocations: results[sentence] as Collocation[],
              },
            ];
          });
          const normalizedPublishBatchSize =
            normalizePublishBatchSize(publishBatchSize);

          for (
            let publishIndex = 0;
            publishIndex < publishItems.length;
            publishIndex += normalizedPublishBatchSize
          ) {
            ensureActive();
            const publishBatch = publishItems.slice(
              publishIndex,
              publishIndex + normalizedPublishBatchSize,
            );
            publishBatch.forEach(({ sentence, collocations }) => {
              const hash = hashSentence(sentence);
              scope.cache.set(hash, collocations);
              scope.retryAt.delete(hash);
              scope.pending.delete(hash);
            });

            publishSentenceUpdates(
              publishBatch.map(({ sentence }) => hashSentence(sentence)),
            );
            scope.diagnostics.publishWaveCount += 1;
            publishDiagnosticsUpdate();

            if (publishCacheVersion && mountedRef.current) {
              setVersion((current) => current + 1);
            }

            if (
              publishIndex + normalizedPublishBatchSize <
              publishItems.length
            ) {
              await waitForNextFrame();
            }
          }
        };

        const loadChunk = async (
          chunk: string[],
          isRootChunk = false,
        ): Promise<void> => {
          ensureActive();
          if (!isRootChunk) {
            if (legacySplitState.remaining <= 0) {
              markForRetry(chunk, DEFAULT_FAILURE_RETRY_AFTER_MS);
              legacySplitState.failedSentenceCount += chunk.length;
              return;
            }
            legacySplitState.remaining -= 1;
          }

          try {
            const batchResult = await requestChunk(chunk);
            await publishBatchResult(chunk, batchResult);
          } catch (error) {
            ensureActive();
            if (isAbortError(error)) throw createAbortError();
            if (isUsageErrorCode((error as { code?: unknown })?.code)) {
              scope.usageDenied = true;
              latestPrefetchSentencesRef.current = [];
              throw error;
            }
            if (getErrorStatus(error) !== 503) throw error;

            if (chunk.length > 1 && legacySplitState.remaining >= 2) {
              const midpoint = Math.floor(chunk.length / 2);
              await loadChunk(chunk.slice(0, midpoint));
              await loadChunk(chunk.slice(midpoint));
              return;
            }

            markForRetry(chunk, getRetryAfterMs(error));
            legacySplitState.failedSentenceCount += chunk.length;
          }
        };

        try {
          for (
            let index = 0;
            index < toLoad.length;
            index += FOREGROUND_BATCH_LIMIT
          ) {
            ensureActive();
            const chunk = toLoad
              .slice(index, index + FOREGROUND_BATCH_LIMIT)
              .filter((sentence) => !scope.cache.has(hashSentence(sentence)));
            if (!chunk.length) continue;
            const failuresBefore = legacySplitState.failedSentenceCount;
            await loadChunk(chunk, true);
            const failedSentenceCount =
              legacySplitState.failedSentenceCount - failuresBefore;
            if (failedSentenceCount > 0) {
              reportSharedActionFailure(
                { status: 503, code: "collocation_provider_failed" },
                {
                  operation: "sentence_study.collocations.load",
                  severity: "warning",
                },
              );
            }
          }
        } catch (error) {
          if (
            !isAbortError(error) &&
            !controller.signal.aborted &&
            !scope.usageDenied
          ) {
            reportSharedActionFailure(error, {
              operation: "sentence_study.collocations.load",
              severity: "warning",
            });
          }
        } finally {
          const current = foregroundRequestRef.current;
          if (current?.generation === generation) {
            hashes.forEach((hash) => scope.pending.delete(hash));
            foregroundRequestRef.current = null;
            if (publishLoading && mountedRef.current) {
              setIsLoading(false);
            }
          }
        }
      };

      const request: ForegroundRequest = {
        canGenerate,
        controller,
        generation,
        hashes,
        key: requestKey,
        pending: scope.pending,
        promise: Promise.resolve(),
      };
      request.promise = run();
      foregroundRequestRef.current = request;
      return request.promise;
    },
    [
      cancelActivePrefetch,
      canUse,
      enabled,
      foregroundDemandPolicy,
      permissionAllowed,
      publishBatchSize,
      publishCacheVersion,
      publishLoading,
      publishDiagnosticsUpdate,
      publishSentenceUpdates,
      scope,
    ],
  );
  loadCollocationsRef.current = loadCollocations;

  const collocationStore = useMemo<CollocationStore>(
    () => ({
      getCollocations: getCollocationsStable,
      getSentencesSnapshot,
      subscribeSentences,
    }),
    [getCollocationsStable, getSentencesSnapshot, subscribeSentences],
  );

  /**
   * Prefetch collocations for upcoming sentences (fire-and-forget)
   * Uses the backend's prefetch API which runs in background
   */
  const prefetchCollocations = useCallback(
    (sentences: string[]): void => {
      if (
        !enabled ||
        !permissionAllowed ||
        canUse?.() === false ||
        scope.usageDenied ||
        !mountedRef.current ||
        currentScopeRef.current !== scope ||
        !sentences?.length
      )
        return;

      latestPrefetchSentencesRef.current = sentences;
      const permissionEpoch = permissionEpochRef.current;

      if (prefetchTimerRef.current !== null) {
        clearTimeout(prefetchTimerRef.current);
      }

      prefetchTimerRef.current = setTimeout(() => {
        prefetchTimerRef.current = null;
        if (
          scope.usageDenied ||
          canUse?.() === false ||
          permissionEpochRef.current !== permissionEpoch
        )
          return;
        const sentences = latestPrefetchSentencesRef.current;
        const foreground = foregroundRequestRef.current;
        if (foreground) {
          // Keep latest-window demand while foreground work owns the provider.
          // Re-enter the debounce after it settles, giving serialized foreground
          // windows priority without polling or requiring another scroll event.
          void foreground.promise.then(() => {
            if (
              mountedRef.current &&
              currentScopeRef.current === scope &&
              latestPrefetchSentencesRef.current === sentences &&
              permissionEpochRef.current === permissionEpoch &&
              canUse?.() !== false
            ) {
              prefetchCollocationsRef.current(sentences);
            }
          });
          return;
        }
        latestPrefetchSentencesRef.current = [];

        const seen = new Set<string>();
        const batchSize = Math.min(
          PREFETCH_BATCH_LIMIT,
          Math.max(0, Math.floor(prefetchAhead)),
        );
        const toFetch: string[] = [];

        for (const sentence of sentences) {
          if (toFetch.length >= batchSize) break;
          if (!sentence?.trim()) continue;

          const hash = hashSentence(sentence);
          if (
            seen.has(hash) ||
            scope.cache.has(hash) ||
            scope.pending.has(hash) ||
            scope.prefetched.has(hash)
          ) {
            continue;
          }

          seen.add(hash);
          toFetch.push(sentence);
        }

        if (!toFetch.length) return;

        cancelActivePrefetch();
        toFetch.forEach((sentence) => {
          scope.prefetched.add(hashSentence(sentence));
        });
        const prefetchHashes = toFetch.map(hashSentence);
        const controller = new AbortController();
        const activePrefetch = {
          controller,
          hashes: prefetchHashes,
          prefetched: scope.prefetched,
        };
        prefetchRequestRef.current = activePrefetch;
        const releasePrefetched = () => {
          prefetchHashes.forEach((hash) => {
            scope.prefetched.delete(hash);
          });
        };
        const clearActivePrefetch = () => {
          if (prefetchRequestRef.current === activePrefetch) {
            prefetchRequestRef.current = null;
          }
        };

        try {
          const request = sentenceStudyApi.prefetchCollocations(toFetch, {
            signal: controller.signal,
          }) as
            | Promise<{ count?: unknown }>
            | {
                then?: (
                  onFulfilled: (response: { count?: unknown }) => void,
                ) => {
                  catch?: (onRejected: (error: unknown) => void) => unknown;
                };
                catch?: (onRejected: (error: unknown) => void) => unknown;
              };
          const onRejected = (error: unknown) => {
            if (
              !controller.signal.aborted &&
              isUsageErrorCode((error as { code?: unknown })?.code)
            ) {
              scope.usageDenied = true;
              latestPrefetchSentencesRef.current = [];
            }
            releasePrefetched();
            clearActivePrefetch();
            if (
              !controller.signal.aborted &&
              !isAbortError(error) &&
              !scope.usageDenied
            ) {
              reportSharedActionFailure(error, {
                operation: "sentence_study.collocations.prefetch",
                severity: "warning",
              });
            }
          };

          if (typeof request.then === "function") {
            void request
              .then((response) => {
                const count = Number(
                  (response as { count?: unknown } | undefined)?.count,
                );
                if (Number.isFinite(count) && count <= 0) {
                  releasePrefetched();
                }
                clearActivePrefetch();
              })
              .catch?.(onRejected);
          } else if (typeof request.catch === "function") {
            void request.catch(onRejected);
          }
        } catch (error) {
          if (
            !controller.signal.aborted &&
            isUsageErrorCode((error as { code?: unknown })?.code)
          ) {
            scope.usageDenied = true;
            latestPrefetchSentencesRef.current = [];
          }
          releasePrefetched();
          clearActivePrefetch();
          if (
            !controller.signal.aborted &&
            !isAbortError(error) &&
            !scope.usageDenied
          ) {
            reportSharedActionFailure(error, {
              operation: "sentence_study.collocations.prefetch",
              severity: "warning",
            });
          }
        }
      }, PREFETCH_DEBOUNCE_MS);
    },
    [
      cancelActivePrefetch,
      canUse,
      enabled,
      permissionAllowed,
      prefetchAhead,
      scope,
    ],
  );
  prefetchCollocationsRef.current = prefetchCollocations;

  useLayoutEffect(() => {
    if (permissionAllowed) return;
    permissionEpochRef.current += 1;
    const foreground = foregroundRequestRef.current;
    if (foreground?.canGenerate) foreground.controller.abort();
    latestPrefetchSentencesRef.current = [];
    if (prefetchTimerRef.current !== null) {
      clearTimeout(prefetchTimerRef.current);
      prefetchTimerRef.current = null;
    }
    cancelActivePrefetch();
    scope.prefetched.clear();
  }, [cancelActivePrefetch, permissionAllowed, scope]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      latestPrefetchSentencesRef.current = [];
      foregroundGenerationRef.current += 1;
      const foreground = foregroundRequestRef.current;
      foreground?.controller.abort();
      foreground?.hashes.forEach((hash) => foreground.pending.delete(hash));
      foregroundRequestRef.current = null;
      if (prefetchTimerRef.current !== null) {
        clearTimeout(prefetchTimerRef.current);
        prefetchTimerRef.current = null;
      }
      cancelActivePrefetch();
    };
  }, [cancelActivePrefetch, scope]);

  useEffect(() => {
    if (enabled) return;
    scope.usageDenied = false;
    latestPrefetchSentencesRef.current = [];
    foregroundGenerationRef.current += 1;
    const foreground = foregroundRequestRef.current;
    foreground?.controller.abort();
    foreground?.hashes.forEach((hash) => foreground.pending.delete(hash));
    foregroundRequestRef.current = null;
    if (prefetchTimerRef.current !== null) {
      clearTimeout(prefetchTimerRef.current);
      prefetchTimerRef.current = null;
    }
    cancelActivePrefetch();
    if (publishLoading) setIsLoading(false);
  }, [cancelActivePrefetch, enabled, publishLoading, scope]);

  return {
    collocationsMap: scope.cache,
    getCollocations,
    loadCollocations,
    prefetchCollocations,
    isLoaded,
    isLoading,
    cacheVersion: version,
    collocationStore,
    diagnostics: { ...scope.diagnostics },
  };
}

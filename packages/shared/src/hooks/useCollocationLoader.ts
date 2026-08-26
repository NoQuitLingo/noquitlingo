import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sentenceStudyApi } from "@lumoralingo/api";

const PREFETCH_DEBOUNCE_MS = 250;
const PREFETCH_BATCH_LIMIT = 5;
const FOREGROUND_BATCH_LIMIT = 10;
const MAX_OVERLOAD_RETRIES = 2;
const DEFAULT_RETRY_AFTER_MS = 1_000;
const MAX_RETRY_AFTER_MS = 5_000;

interface ForegroundRequest {
  controller: AbortController;
  generation: number;
  hashes: Set<string>;
  key: string;
  promise: Promise<void>;
}

interface PrefetchRequest {
  controller: AbortController;
  hashes: string[];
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

/**
 * Options for useCollocationLoader hook
 */
export interface UseCollocationLoaderOptions {
  /** Number of sentences to prefetch ahead */
  prefetchAhead?: number;
  /** Enable/disable the loader */
  enabled?: boolean;
  /** Publish loading state updates. Disable for render-sensitive readers. */
  publishLoading?: boolean;
  /** Number of loaded sentences to publish per render update. */
  publishBatchSize?: number;
  /** Publish broad hook cache-version updates. Disable when using collocationStore subscriptions. */
  publishCacheVersion?: boolean;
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
    enabled = true,
    publishLoading = true,
    publishBatchSize,
    publishCacheVersion = true,
  } = options;

  // In-memory cache (persists across re-renders)
  const cacheRef = useRef<Map<string, Collocation[]>>(new Map());

  // Track pending requests to avoid duplicates
  const pendingRef = useRef<Set<string>>(new Set());
  const foregroundGenerationRef = useRef(0);
  const foregroundRequestRef = useRef<ForegroundRequest | null>(null);
  const mountedRef = useRef(true);

  // Track background prefetch requests separately. A prefetch request warms the
  // backend cache only, so it must not make foreground loads skip the sentence.
  const prefetchedRef = useRef<Set<string>>(new Set());
  const prefetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestPrefetchSentencesRef = useRef<string[]>([]);
  const prefetchRequestRef = useRef<PrefetchRequest | null>(null);

  // Loading state
  const [isLoading, setIsLoading] = useState(false);

  // Force re-render when cache updates - this version is used to invalidate getCollocations
  const [version, setVersion] = useState(0);

  const sentenceVersionsRef = useRef<Map<string, number>>(new Map());
  const listenersRef = useRef<Map<string, Set<() => void>>>(new Map());

  /**
   * Get collocations for a sentence from cache
   * Note: depends on `version` to ensure consumers re-render when cache updates
   */
  const getCollocations = useCallback(
    (sentence: string): Collocation[] | undefined => {
      if (!enabled || !sentence) return undefined;
      const hash = hashSentence(sentence);
      return cacheRef.current.get(hash);
    },
    [enabled, version], // version dependency ensures this updates when cache changes
  );

  const getCollocationsStable = useCallback(
    (sentence: string): Collocation[] | undefined => {
      if (!enabled || !sentence) return undefined;
      return cacheRef.current.get(hashSentence(sentence));
    },
    [enabled],
  );

  const getSentencesSnapshot = useCallback((sentences: string[]): string => {
    if (!sentences.length) return "";
    return sentences
      .map((sentence) => {
        const hash = hashSentence(sentence);
        return `${hash}:${sentenceVersionsRef.current.get(hash) || 0}`;
      })
      .join("|");
  }, []);

  const subscribeSentences = useCallback(
    (sentences: string[], listener: () => void): (() => void) => {
      const hashes = Array.from(
        new Set(sentences.filter(Boolean).map(hashSentence)),
      );
      if (!hashes.length) return () => {};

      hashes.forEach((hash) => {
        let listeners = listenersRef.current.get(hash);
        if (!listeners) {
          listeners = new Set();
          listenersRef.current.set(hash, listeners);
        }
        listeners.add(listener);
      });

      return () => {
        hashes.forEach((hash) => {
          const listeners = listenersRef.current.get(hash);
          if (!listeners) return;
          listeners.delete(listener);
          if (listeners.size === 0) {
            listenersRef.current.delete(hash);
          }
        });
      };
    },
    [],
  );

  const publishSentenceUpdates = useCallback((hashes: string[]) => {
    const listeners = new Set<() => void>();
    hashes.forEach((hash) => {
      sentenceVersionsRef.current.set(
        hash,
        (sentenceVersionsRef.current.get(hash) || 0) + 1,
      );
      listenersRef.current.get(hash)?.forEach((listener) => {
        listeners.add(listener);
      });
    });
    listeners.forEach((listener) => listener());
  }, []);

  const cancelActivePrefetch = useCallback(() => {
    const request = prefetchRequestRef.current;
    if (!request) return;
    request.controller.abort();
    request.hashes.forEach((hash) => prefetchedRef.current.delete(hash));
    prefetchRequestRef.current = null;
  }, []);

  /**
   * Check if a sentence's collocations are loaded
   */
  const isLoaded = useCallback(
    (sentence: string): boolean => {
      if (!enabled || !sentence) return false;
      const hash = hashSentence(sentence);
      return cacheRef.current.has(hash);
    },
    [enabled],
  );

  /**
   * Load collocations for specific sentences
   * Uses batch API for efficiency (max 10 sentences per request)
   */
  const loadCollocations = useCallback(
    async (sentences: string[]): Promise<void> => {
      if (!enabled || !sentences?.length) {
        return;
      }

      const seen = new Set<string>();
      const toLoad = sentences.filter((sentence) => {
        if (!sentence?.trim()) return false;
        const hash = hashSentence(sentence);
        if (seen.has(hash) || cacheRef.current.has(hash)) return false;
        seen.add(hash);
        return true;
      });

      if (!toLoad.length) return;

      const hashes = new Set(toLoad.map(hashSentence));
      const requestKey = Array.from(hashes).sort().join("|");
      const existing = foregroundRequestRef.current;
      if (existing?.key === requestKey) {
        return existing.promise;
      }

      foregroundGenerationRef.current += 1;
      const generation = foregroundGenerationRef.current;
      if (existing) {
        existing.controller.abort();
        existing.hashes.forEach((hash) => pendingRef.current.delete(hash));
      }
      cancelActivePrefetch();

      if (publishLoading) {
        setIsLoading(true);
      }

      hashes.forEach((hash) => pendingRef.current.add(hash));
      const controller = new AbortController();

      const run = async () => {
        try {
          for (
            let index = 0;
            index < toLoad.length;
            index += FOREGROUND_BATCH_LIMIT
          ) {
            if (
              controller.signal.aborted ||
              foregroundGenerationRef.current !== generation
            ) {
              throw createAbortError();
            }

            const chunk = toLoad.slice(index, index + FOREGROUND_BATCH_LIMIT);
            let batchResult:
              | { results?: Record<string, unknown[]> }
              | undefined;

            for (
              let attempt = 0;
              attempt <= MAX_OVERLOAD_RETRIES;
              attempt += 1
            ) {
              try {
                batchResult = await sentenceStudyApi.detectCollocationsBatch(
                  chunk,
                  { signal: controller.signal },
                );
                break;
              } catch (error) {
                if (
                  controller.signal.aborted ||
                  foregroundGenerationRef.current !== generation ||
                  isAbortError(error)
                ) {
                  throw createAbortError();
                }
                if (
                  getErrorStatus(error) !== 429 ||
                  attempt >= MAX_OVERLOAD_RETRIES
                ) {
                  throw error;
                }
                await waitForRetry(getRetryAfterMs(error), controller.signal);
              }
            }

            if (
              !batchResult ||
              controller.signal.aborted ||
              foregroundGenerationRef.current !== generation
            ) {
              throw createAbortError();
            }

            const results = batchResult.results || {};
            const publishItems = chunk.map((sentence) => ({
              sentence,
              collocations: (results[sentence] || []) as Collocation[],
            }));
            const normalizedPublishBatchSize =
              normalizePublishBatchSize(publishBatchSize);

            for (
              let publishIndex = 0;
              publishIndex < publishItems.length;
              publishIndex += normalizedPublishBatchSize
            ) {
              if (
                controller.signal.aborted ||
                foregroundGenerationRef.current !== generation
              ) {
                throw createAbortError();
              }

              const publishBatch = publishItems.slice(
                publishIndex,
                publishIndex + normalizedPublishBatchSize,
              );
              publishBatch.forEach(({ sentence, collocations }) => {
                const hash = hashSentence(sentence);
                cacheRef.current.set(hash, collocations);
                pendingRef.current.delete(hash);
              });

              publishSentenceUpdates(
                publishBatch.map(({ sentence }) => hashSentence(sentence)),
              );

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
          }
        } catch (error) {
          if (!isAbortError(error) && !controller.signal.aborted) {
            console.error(
              `[useCollocationLoader] Batch load failed status=${getErrorStatus(error) ?? "unknown"}`,
            );
          }
        } finally {
          const current = foregroundRequestRef.current;
          if (current?.generation === generation) {
            hashes.forEach((hash) => pendingRef.current.delete(hash));
            foregroundRequestRef.current = null;
            if (publishLoading && mountedRef.current) {
              setIsLoading(false);
            }
          }
        }
      };

      const request: ForegroundRequest = {
        controller,
        generation,
        hashes,
        key: requestKey,
        promise: Promise.resolve(),
      };
      request.promise = run();
      foregroundRequestRef.current = request;
      return request.promise;
    },
    [
      cancelActivePrefetch,
      enabled,
      publishBatchSize,
      publishCacheVersion,
      publishLoading,
      publishSentenceUpdates,
    ],
  );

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
      if (!enabled || !sentences?.length) return;

      latestPrefetchSentencesRef.current = sentences;

      if (prefetchTimerRef.current !== null) {
        clearTimeout(prefetchTimerRef.current);
      }

      prefetchTimerRef.current = setTimeout(() => {
        prefetchTimerRef.current = null;
        if (foregroundRequestRef.current) return;

        const seen = new Set<string>();
        const batchSize = Math.min(
          PREFETCH_BATCH_LIMIT,
          Math.max(0, Math.floor(prefetchAhead)),
        );
        const toFetch: string[] = [];

        for (const sentence of latestPrefetchSentencesRef.current) {
          if (toFetch.length >= batchSize) break;
          if (!sentence?.trim()) continue;

          const hash = hashSentence(sentence);
          if (
            seen.has(hash) ||
            cacheRef.current.has(hash) ||
            pendingRef.current.has(hash) ||
            prefetchedRef.current.has(hash)
          ) {
            continue;
          }

          seen.add(hash);
          toFetch.push(sentence);
        }

        if (!toFetch.length) return;

        cancelActivePrefetch();
        toFetch.forEach((sentence) => {
          prefetchedRef.current.add(hashSentence(sentence));
        });
        const prefetchHashes = toFetch.map(hashSentence);
        const controller = new AbortController();
        const activePrefetch = { controller, hashes: prefetchHashes };
        prefetchRequestRef.current = activePrefetch;
        const releasePrefetched = () => {
          prefetchHashes.forEach((hash) => {
            prefetchedRef.current.delete(hash);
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
            releasePrefetched();
            clearActivePrefetch();
            if (!controller.signal.aborted && !isAbortError(error)) {
              console.error(
                `[useCollocationLoader] Prefetch failed status=${getErrorStatus(error) ?? "unknown"}`,
              );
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
          releasePrefetched();
          clearActivePrefetch();
          if (!controller.signal.aborted && !isAbortError(error)) {
            console.error(
              `[useCollocationLoader] Prefetch failed status=${getErrorStatus(error) ?? "unknown"}`,
            );
          }
        }
      }, PREFETCH_DEBOUNCE_MS);
    },
    [cancelActivePrefetch, enabled, prefetchAhead],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      foregroundGenerationRef.current += 1;
      const foreground = foregroundRequestRef.current;
      foreground?.controller.abort();
      foreground?.hashes.forEach((hash) => pendingRef.current.delete(hash));
      foregroundRequestRef.current = null;
      if (prefetchTimerRef.current !== null) {
        clearTimeout(prefetchTimerRef.current);
        prefetchTimerRef.current = null;
      }
      cancelActivePrefetch();
    };
  }, [cancelActivePrefetch]);

  useEffect(() => {
    if (enabled) return;
    foregroundGenerationRef.current += 1;
    const foreground = foregroundRequestRef.current;
    foreground?.controller.abort();
    foreground?.hashes.forEach((hash) => pendingRef.current.delete(hash));
    foregroundRequestRef.current = null;
    if (prefetchTimerRef.current !== null) {
      clearTimeout(prefetchTimerRef.current);
      prefetchTimerRef.current = null;
    }
    cancelActivePrefetch();
    if (publishLoading) setIsLoading(false);
  }, [cancelActivePrefetch, enabled, publishLoading]);

  return {
    collocationsMap: cacheRef.current,
    getCollocations,
    loadCollocations,
    prefetchCollocations,
    isLoaded,
    isLoading,
    cacheVersion: version,
    collocationStore,
  };
}

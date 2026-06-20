import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sentenceStudyApi } from "@lumoralingo/api";

const PREFETCH_DEBOUNCE_MS = 250;
const PREFETCH_BATCH_LIMIT = 5;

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
  subscribeSentences: (
    sentences: string[],
    listener: () => void,
  ) => () => void;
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

  // Track background prefetch requests separately. A prefetch request warms the
  // backend cache only, so it must not make foreground loads skip the sentence.
  const prefetchedRef = useRef<Set<string>>(new Set());
  const prefetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestPrefetchSentencesRef = useRef<string[]>([]);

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
      const hashes = Array.from(new Set(sentences.filter(Boolean).map(hashSentence)));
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

      // Filter out already loaded/pending sentences
      const toLoad = sentences.filter((s) => {
        const hash = hashSentence(s);
        return (
          s &&
          s.trim() &&
          !cacheRef.current.has(hash) &&
          !pendingRef.current.has(hash)
        );
      });

      if (!toLoad.length) return;

      if (publishLoading) {
        setIsLoading(true);
      }

      // Mark as pending
      toLoad.forEach((s) => pendingRef.current.add(hashSentence(s)));

      try {
        // Backend batch endpoint accepts max 10 sentences.
        // Split client-side to avoid silent truncation and stale empty-cache writes.
        const chunkSize = 10;
        for (let i = 0; i < toLoad.length; i += chunkSize) {
          const chunk = toLoad.slice(i, i + chunkSize);
          const batchResult =
            await sentenceStudyApi.detectCollocationsBatch(chunk);

          const results = batchResult.results || {};
          const publishItems = chunk.map((sentence) => ({
            sentence,
            collocations: (results[sentence] || []) as Collocation[],
          }));
          const normalizedPublishBatchSize = normalizePublishBatchSize(
            publishBatchSize,
          );

          for (
            let publishIndex = 0;
            publishIndex < publishItems.length;
            publishIndex += normalizedPublishBatchSize
          ) {
            publishItems
              .slice(publishIndex, publishIndex + normalizedPublishBatchSize)
              .forEach(({ sentence, collocations }) => {
                const hash = hashSentence(sentence);
                cacheRef.current.set(hash, collocations);
                pendingRef.current.delete(hash);
              });

            publishSentenceUpdates(
              publishItems
                .slice(publishIndex, publishIndex + normalizedPublishBatchSize)
                .map(({ sentence }) => hashSentence(sentence)),
            );

            if (publishCacheVersion) {
              setVersion((v) => v + 1);
            }

            if (publishIndex + normalizedPublishBatchSize < publishItems.length) {
              await waitForNextFrame();
            }
          }
        }
      } catch (e) {
        console.error("[useCollocationLoader] Batch load failed:", e);
        // Clear pending on error
        toLoad.forEach((s) => pendingRef.current.delete(hashSentence(s)));
      } finally {
        if (publishLoading) {
          setIsLoading(false);
        }
      }
    },
    [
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

  useEffect(() => {
    return () => {
      if (prefetchTimerRef.current !== null) {
        clearTimeout(prefetchTimerRef.current);
      }
    };
  }, []);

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

        toFetch.forEach((sentence) => {
          prefetchedRef.current.add(hashSentence(sentence));
        });
        const prefetchHashes = toFetch.map(hashSentence);
        const releasePrefetched = () => {
          prefetchHashes.forEach((hash) => {
            prefetchedRef.current.delete(hash);
          });
        };

        try {
          const request = sentenceStudyApi.prefetchCollocations(toFetch) as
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
            console.error("[useCollocationLoader] Prefetch failed:", error);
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
              })
              .catch?.(onRejected);
          } else if (typeof request.catch === "function") {
            void request.catch(onRejected);
          }
        } catch (error) {
          releasePrefetched();
          console.error("[useCollocationLoader] Prefetch failed:", error);
        }
      }, PREFETCH_DEBOUNCE_MS);
    },
    [enabled, prefetchAhead],
  );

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

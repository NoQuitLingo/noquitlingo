import {
  filterCollocationsByLevel,
  type Collocation,
  type CollocationDisplayLevel,
  type CollocationStore,
} from "@noquitlingo/shared";

import type { ReadingBenchmarkData } from "./readingBenchmarkData";

export interface ReadingBenchmarkAsyncBatchMetadata {
  batchId?: number;
  delayMs?: number;
  cpuBurnMs?: number;
  reason?: string;
}

export interface ReadingBenchmarkAsyncBatchReport {
  batchId: number;
  sentenceCount: number;
  listenerCount: number;
  pendingBatchCount: number;
  delayMs: number;
  cpuBurnMs: number;
  reason: string;
}

export interface ReadingBenchmarkAsyncStoreSnapshot {
  availableSentenceCount: number;
  pendingBatchCount: number;
  version: number;
}

export interface ReadingBenchmarkAsyncCollocationStore extends CollocationStore {
  publishBatch: (
    sentences: string[],
    metadata?: ReadingBenchmarkAsyncBatchMetadata,
  ) => ReadingBenchmarkAsyncBatchReport;
  scheduleBatch: (
    sentences: string[],
    metadata?: ReadingBenchmarkAsyncBatchMetadata,
  ) => ReturnType<typeof setTimeout>;
  reset: () => void;
  getSnapshot: () => ReadingBenchmarkAsyncStoreSnapshot;
}

const normalizeSentence = (sentence: string): string =>
  sentence.replace(/\s+/g, " ").trim();

const burnCpu = (durationMs: number) => {
  if (durationMs <= 0) {
    return;
  }

  const startedAt = Date.now();
  let guard = 0;
  const maxIterations = Math.max(1000, durationMs * 50000);
  while (Date.now() - startedAt < durationMs && guard < maxIterations) {
    guard += 1;
    // Benchmark-only busy loop to reproduce JS starvation under controlled stress.
  }
};

export function createReadingBenchmarkAsyncCollocationStore({
  data,
  level = "full",
}: {
  data: ReadingBenchmarkData;
  level?: CollocationDisplayLevel;
}): ReadingBenchmarkAsyncCollocationStore {
  const collocationIndex = new Map<string, Collocation[]>();
  Object.entries(data.collocationsBySentence).forEach(
    ([sentence, collocations]) => {
      collocationIndex.set(normalizeSentence(sentence), collocations);
    },
  );

  let version = 0;
  let nextBatchId = 1;
  let pendingBatchCount = 0;
  const availableSentences = new Set<string>();
  const listeners = new Map<string, Set<() => void>>();

  const notifySentences = (sentences: string[]): number => {
    const uniqueListeners = new Set<() => void>();
    sentences.forEach((sentence) => {
      listeners
        .get(sentence)
        ?.forEach((listener) => uniqueListeners.add(listener));
    });
    uniqueListeners.forEach((listener) => listener());
    return uniqueListeners.size;
  };

  const store: ReadingBenchmarkAsyncCollocationStore = {
    getCollocations: (sentence: string) => {
      const normalized = normalizeSentence(sentence);
      if (!availableSentences.has(normalized)) {
        return undefined;
      }
      const collocations = collocationIndex.get(normalized);
      return collocations
        ? filterCollocationsByLevel(collocations, level)
        : undefined;
    },
    getSentencesSnapshot: (sentences: string[]) =>
      sentences
        .map((sentence) => {
          const normalized = normalizeSentence(sentence);
          const count = availableSentences.has(normalized)
            ? collocationIndex.get(normalized)?.length || 0
            : 0;
          return `${normalized}:${count}`;
        })
        .join("|") + `|v:${version}`,
    subscribeSentences: (sentences: string[], listener: () => void) => {
      const normalizedSentences = Array.from(
        new Set(sentences.map(normalizeSentence).filter(Boolean)),
      );
      normalizedSentences.forEach((sentence) => {
        const sentenceListeners =
          listeners.get(sentence) || new Set<() => void>();
        sentenceListeners.add(listener);
        listeners.set(sentence, sentenceListeners);
      });

      return () => {
        normalizedSentences.forEach((sentence) => {
          const sentenceListeners = listeners.get(sentence);
          sentenceListeners?.delete(listener);
          if (sentenceListeners?.size === 0) {
            listeners.delete(sentence);
          }
        });
      };
    },
    publishBatch: (sentences, metadata = {}) => {
      const normalizedSentences = Array.from(
        new Set(sentences.map(normalizeSentence).filter(Boolean)),
      );
      const batchId = metadata.batchId ?? nextBatchId;
      nextBatchId = Math.max(nextBatchId, batchId + 1);
      burnCpu(metadata.cpuBurnMs ?? 0);
      normalizedSentences.forEach((sentence) =>
        availableSentences.add(sentence),
      );
      version += 1;
      const listenerCount = notifySentences(normalizedSentences);
      return {
        batchId,
        sentenceCount: normalizedSentences.length,
        listenerCount,
        pendingBatchCount,
        delayMs: metadata.delayMs ?? 0,
        cpuBurnMs: metadata.cpuBurnMs ?? 0,
        reason: metadata.reason ?? "manual",
      };
    },
    scheduleBatch: (sentences, metadata = {}) => {
      pendingBatchCount += 1;
      const delayMs = metadata.delayMs ?? 0;
      return setTimeout(() => {
        pendingBatchCount = Math.max(0, pendingBatchCount - 1);
        store.publishBatch(sentences, { ...metadata, delayMs });
      }, delayMs);
    },
    reset: () => {
      version += 1;
      pendingBatchCount = 0;
      availableSentences.clear();
      nextBatchId = 1;
      notifySentences(Array.from(collocationIndex.keys()));
    },
    getSnapshot: () => ({
      availableSentenceCount: availableSentences.size,
      pendingBatchCount,
      version,
    }),
  };

  return store;
}

import { parseResumeAnchor, type ArticleDetail } from "@lumoralingo/shared";

export type ReaderResumeAnchor =
  | { kind: "sentence"; index: number }
  | { kind: "page"; index: number };

export type ReaderRestorePhase =
  | "idle"
  | "restorePending"
  | "restoring"
  | "restored";

type ReaderRestoreSettleTimer = ReturnType<typeof setTimeout> | number;

export interface ReaderRestoreSettleScheduler {
  setTimeout(callback: () => void, delay?: number): ReaderRestoreSettleTimer;
  clearTimeout(id: ReaderRestoreSettleTimer): void;
  requestAnimationFrame(callback: () => void): number;
}

interface ReaderLoadRestoreOptions {
  currentSentenceIndex: number | null;
  resumeAnchor: ReaderResumeAnchor | null;
  hasAppliedResume: boolean;
  shouldRestoreCurrentSentence: boolean;
}

type ReaderJumpBehavior = "smooth" | "auto";

interface ReaderLoadRestorePlan {
  sentenceIndex: number;
  behavior: ReaderJumpBehavior;
  waitForInteractions: boolean;
}

interface ReaderCollocationLoadingOptions {
  readerBootstrapReady: boolean;
  resumeAnchor: ReaderResumeAnchor | null;
  restorePhase: ReaderRestorePhase;
}

const INITIAL_READER_COLLOCATION_COUNT = 6;
const READER_COLLOCATION_BEFORE = 2;
const READER_COLLOCATION_AFTER = 6;
const READER_COLLOCATION_PREFETCH_COUNT = 6;

const normalizeSentenceIndex = (value: number | null): number | null => {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return null;
  }

  const normalized = Math.floor(value);
  return normalized >= 0 ? normalized : null;
};

const normalizeSentenceIndexForLength = (
  value: number | null | undefined,
  length: number,
): number | null => {
  if (length <= 0 || typeof value !== "number" || !Number.isFinite(value)) {
    return null;
  }

  return Math.min(Math.max(Math.floor(value), 0), length - 1);
};

const getDefaultRestoreSettleScheduler = (): ReaderRestoreSettleScheduler => ({
  setTimeout,
  clearTimeout,
  requestAnimationFrame:
    typeof requestAnimationFrame === "function"
      ? requestAnimationFrame
      : (callback) => {
          setTimeout(callback, 16);
          return 0;
        },
});

export const getResumeAnchor = (
  article?: ArticleDetail | null,
): ReaderResumeAnchor | null => {
  const metadata = article?.metadata as
    | {
        resume_anchor?: unknown;
      }
    | null
    | undefined;
  return parseResumeAnchor(metadata ?? null);
};

export const getReaderCollocationSentencesAroundIndex = (
  sentences: string[],
  sentenceIndex: number | null | undefined,
): string[] => {
  const normalizedIndex = normalizeSentenceIndexForLength(
    sentenceIndex,
    sentences.length,
  );
  if (normalizedIndex === null) {
    return [];
  }

  const start = Math.max(0, normalizedIndex - READER_COLLOCATION_BEFORE);
  const end = Math.min(
    sentences.length,
    normalizedIndex + READER_COLLOCATION_AFTER + 1,
  );
  return sentences.slice(start, end);
};

export const getReaderCollocationPrefetchSentences = (
  sentences: string[],
  sentenceIndex: number | null | undefined,
): string[] => {
  const normalizedIndex = normalizeSentenceIndexForLength(
    sentenceIndex,
    sentences.length,
  );
  if (normalizedIndex === null) {
    return [];
  }

  const start = Math.min(
    sentences.length,
    normalizedIndex + READER_COLLOCATION_AFTER + 1,
  );
  return sentences.slice(start, start + READER_COLLOCATION_PREFETCH_COUNT);
};

export const getInitialReaderCollocationSentences = (
  sentences: string[],
  resumeAnchor: ReaderResumeAnchor | null,
): string[] => {
  if (resumeAnchor?.kind === "sentence") {
    return getReaderCollocationSentencesAroundIndex(sentences, resumeAnchor.index);
  }

  if (resumeAnchor?.kind === "page") {
    return [];
  }

  return sentences.slice(0, INITIAL_READER_COLLOCATION_COUNT);
};

export const canStartReaderCollocationLoading = ({
  readerBootstrapReady,
  resumeAnchor,
  restorePhase,
}: ReaderCollocationLoadingOptions): boolean => {
  if (!readerBootstrapReady) {
    return false;
  }

  if (resumeAnchor?.kind !== "sentence") {
    return true;
  }

  return restorePhase === "restoring" || restorePhase === "restored";
};

export const shouldSuppressAnchorReportForRestore = (
  phase: ReaderRestorePhase,
): boolean => phase === "restorePending" || phase === "restoring";

export const scheduleReaderRestoreSettled = (
  onSettled: () => void,
  scheduler: ReaderRestoreSettleScheduler = getDefaultRestoreSettleScheduler(),
  _delayMs = 180,
): (() => void) => {
  let settled = false;
  const settle = () => {
    if (settled) {
      return;
    }
    settled = true;
    onSettled();
  };

  scheduler.requestAnimationFrame(() => {
    scheduler.requestAnimationFrame(settle);
  });

  const fallbackTimer = scheduler.setTimeout(settle, 500);

  return () => {
    scheduler.clearTimeout(fallbackTimer);
  };
};

export const getReaderLoadRestorePlan = ({
  currentSentenceIndex,
  resumeAnchor,
  hasAppliedResume,
  shouldRestoreCurrentSentence,
}: ReaderLoadRestoreOptions): ReaderLoadRestorePlan | null => {
  const normalizedCurrent = normalizeSentenceIndex(currentSentenceIndex);
  if (normalizedCurrent !== null && shouldRestoreCurrentSentence) {
    return {
      sentenceIndex: normalizedCurrent,
      behavior: "smooth",
      waitForInteractions: false,
    };
  }

  if (normalizedCurrent !== null && hasAppliedResume) {
    return {
      sentenceIndex: normalizedCurrent,
      behavior: "auto",
      waitForInteractions: false,
    };
  }

  if (hasAppliedResume) {
    return null;
  }

  const normalizedResume =
    resumeAnchor?.kind === "sentence"
      ? normalizeSentenceIndex(resumeAnchor.index)
      : null;
  if (normalizedResume === null) {
    return null;
  }

  return {
    sentenceIndex: normalizedResume,
    behavior: "auto",
    waitForInteractions: false,
  };
};

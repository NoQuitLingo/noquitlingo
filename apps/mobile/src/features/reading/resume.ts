import { parseResumeAnchor, type ArticleDetail } from "@noquitlingo/shared";

export type ReaderResumeAnchor =
  { kind: "sentence"; index: number } | { kind: "page"; index: number };

export type ReaderRestorePhase =
  "idle" | "restorePending" | "restoring" | "restored";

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

interface ReaderInitialRestoreDecisionOptions {
  hasAppliedResume: boolean;
  provisionalSentenceIndex: number | null;
  readerBootstrapReady: boolean;
  resumeSentenceIndex: number | null;
}

export type ReaderInitialRestoreDecision =
  | "none"
  | "wait-for-bootstrap"
  | "restore-provisional"
  | "commit-provisional"
  | "restore-final";

interface ReaderRichSentenceWindowOptions {
  isExpanded: boolean;
  resumeSentenceIndex: number | null;
  visibleSentenceIndex: number | null;
}

const INITIAL_READER_COLLOCATION_COUNT = 6;
const READER_VIEWPORT_PREVIOUS_SENTENCE_BUFFER = 8;
const READER_VIEWPORT_NEXT_SENTENCE_BUFFER = 6;
const READER_COLLOCATION_BEFORE = READER_VIEWPORT_PREVIOUS_SENTENCE_BUFFER;
const READER_COLLOCATION_AFTER = 15;
const READER_COLLOCATION_PREFETCH_COUNT = 6;
const READER_RICH_WINDOW_STRIDE = 6;
const READER_RICH_WINDOW_BEFORE = 8;
const READER_RICH_WINDOW_AFTER = 15;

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
    return getReaderCollocationSentencesAroundIndex(
      sentences,
      resumeAnchor.index,
    );
  }

  if (resumeAnchor?.kind === "page") {
    return [];
  }

  return sentences.slice(0, INITIAL_READER_COLLOCATION_COUNT);
};

export const getReaderRichSentenceWindow = ({
  isExpanded,
  resumeSentenceIndex,
  visibleSentenceIndex,
}: ReaderRichSentenceWindowOptions): {
  centerIndex: number;
  before: number;
  after: number;
} | null => {
  const centerIndex = visibleSentenceIndex ?? resumeSentenceIndex ?? 0;

  if (isExpanded) {
    const stableCenterIndex =
      Math.floor(centerIndex / READER_RICH_WINDOW_STRIDE) *
      READER_RICH_WINDOW_STRIDE;
    return {
      centerIndex: stableCenterIndex,
      before: READER_RICH_WINDOW_BEFORE,
      after: READER_RICH_WINDOW_AFTER,
    };
  }

  return {
    centerIndex,
    before: 0,
    after: 0,
  };
};

export const getReaderInitialRestoreDecision = ({
  hasAppliedResume,
  provisionalSentenceIndex,
  readerBootstrapReady,
  resumeSentenceIndex,
}: ReaderInitialRestoreDecisionOptions): ReaderInitialRestoreDecision => {
  const normalizedResume = normalizeSentenceIndex(resumeSentenceIndex);
  if (normalizedResume === null || hasAppliedResume) {
    return "none";
  }

  const normalizedProvisional = normalizeSentenceIndex(
    provisionalSentenceIndex,
  );
  if (normalizedProvisional === normalizedResume) {
    return readerBootstrapReady ? "commit-provisional" : "wait-for-bootstrap";
  }

  return readerBootstrapReady ? "restore-final" : "restore-provisional";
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

export const canLoadReaderNearCollocations = (
  options: ReaderCollocationLoadingOptions,
): boolean =>
  canStartReaderCollocationLoading(options) &&
  !shouldSuppressAnchorReportForRestore(options.restorePhase);

export const shouldSuppressReaderProgressReport = ({
  hasPendingInitialRestore,
  restorePhase,
  resumeRequestKey,
  userOwnedResumeRequestKey,
}: {
  hasPendingInitialRestore: boolean;
  restorePhase: ReaderRestorePhase;
  resumeRequestKey: string | null;
  userOwnedResumeRequestKey: string | null;
}): boolean =>
  shouldSuppressAnchorReportForRestore(restorePhase) ||
  hasPendingInitialRestore ||
  Boolean(resumeRequestKey && userOwnedResumeRequestKey !== resumeRequestKey);

export const scheduleReaderRestoreSettled = (
  onSettled: () => void,
  scheduler: ReaderRestoreSettleScheduler = getDefaultRestoreSettleScheduler(),
  delayMs = 900,
): (() => void) => {
  let settled = false;
  let delayedSettleTimer: ReaderRestoreSettleTimer | null = null;
  const settle = () => {
    if (settled) {
      return;
    }
    settled = true;
    onSettled();
  };

  const fallbackTimer = scheduler.setTimeout(settle, 500);

  scheduler.requestAnimationFrame(() => {
    scheduler.requestAnimationFrame(() => {
      if (settled) {
        return;
      }
      scheduler.clearTimeout(fallbackTimer);
      delayedSettleTimer = scheduler.setTimeout(settle, delayMs);
    });
  });

  return () => {
    scheduler.clearTimeout(fallbackTimer);
    if (delayedSettleTimer !== null) {
      scheduler.clearTimeout(delayedSettleTimer);
    }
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

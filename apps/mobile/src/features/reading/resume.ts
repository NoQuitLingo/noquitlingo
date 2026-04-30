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

interface ReaderBootstrapOptions {
  isInitialContentReady: boolean;
  shouldWaitForStableInitialLoad: boolean;
  isAccessTokenReady: boolean;
  isLookupBootstrapReady: boolean;
  isSettingsHydrated: boolean;
}

const normalizeSentenceIndex = (value: number | null): number | null => {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return null;
  }

  const normalized = Math.floor(value);
  return normalized >= 0 ? normalized : null;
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
        resume_locator?: unknown;
        resume_sentence_index?: unknown;
      }
    | null
    | undefined;
  return parseResumeAnchor(metadata ?? null);
};

export const shouldWaitForStableInitialReaderLoad = (
  resumeAnchor: ReaderResumeAnchor | null,
): boolean => resumeAnchor !== null;

export const isReaderBootstrapReady = ({
  isInitialContentReady,
  shouldWaitForStableInitialLoad,
  isAccessTokenReady,
  isLookupBootstrapReady,
  isSettingsHydrated,
}: ReaderBootstrapOptions): boolean => {
  if (!isInitialContentReady || !isSettingsHydrated) {
    return false;
  }

  if (!shouldWaitForStableInitialLoad) {
    return true;
  }

  return isAccessTokenReady && isLookupBootstrapReady;
};

export const shouldSuppressAnchorReportForRestore = (
  phase: ReaderRestorePhase,
): boolean => phase === "restorePending" || phase === "restoring";

export const scheduleReaderRestoreSettled = (
  onSettled: () => void,
  scheduler: ReaderRestoreSettleScheduler = getDefaultRestoreSettleScheduler(),
  delayMs = 180,
): (() => void) => {
  let settled = false;
  const settle = () => {
    if (settled) {
      return;
    }
    settled = true;
    onSettled();
  };

  const timer = scheduler.setTimeout(() => {
    scheduler.requestAnimationFrame(() => {
      scheduler.requestAnimationFrame(settle);
    });
  }, delayMs);

  return () => {
    scheduler.clearTimeout(timer);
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

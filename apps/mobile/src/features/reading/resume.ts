import { parseResumeLocator, type ArticleDetail } from "@lumoralingo/shared";

interface ReaderLoadRestoreOptions {
  currentSentenceIndex: number | null;
  resumeSentenceIndex: number | null;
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

export const getResumeSentenceIndex = (
  article?: ArticleDetail | null,
): number | null => {
  const metadata = article?.metadata as
    | { resume_locator?: unknown; resume_sentence_index?: unknown }
    | null
    | undefined;
  const locator = parseResumeLocator(metadata ?? null);
  return locator?.kind === "sentence" ? locator.sentenceIndex : null;
};

export const shouldWaitForStableInitialReaderLoad = (
  resumeSentenceIndex: number | null,
): boolean => normalizeSentenceIndex(resumeSentenceIndex) !== null;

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

export const getReaderLoadRestorePlan = ({
  currentSentenceIndex,
  resumeSentenceIndex,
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

  const normalizedResume = normalizeSentenceIndex(resumeSentenceIndex);
  if (normalizedResume === null) {
    return null;
  }

  return {
    sentenceIndex: normalizedResume,
    behavior: "auto",
    waitForInteractions: false,
  };
};

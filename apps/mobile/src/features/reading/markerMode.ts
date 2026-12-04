import type { MobileWordWiseTrace } from "../diagnostics/wordWiseTrace";
import type { UpsertLookupInput } from "./lookupItems";
import type {
  OpenLookupInput,
  ReadingWordWiseController,
} from "@lumoralingo/shared";

export type ReadingMarkerTapMode = {
  markerModeEnabled: boolean;
  isContentReviewMode: boolean;
};

type ReadingDictionaryOpenLookup = (input: OpenLookupInput) => void;

export const shouldOpenDictionaryForReadingTap = ({
  markerModeEnabled,
  isContentReviewMode,
  activation,
}: ReadingMarkerTapMode & { activation?: "tap" | "long-press" }) =>
  isContentReviewMode || !markerModeEnabled || activation === "long-press";

export const getNextReadingMarkerTapMode = ({
  markerModeEnabled,
  isContentReviewMode,
}: ReadingMarkerTapMode): ReadingMarkerTapMode => ({
  markerModeEnabled: isContentReviewMode ? false : !markerModeEnabled,
  isContentReviewMode,
});

export const resolveMarkerModeSentenceIndex = (
  rendererSentenceIndex: number | undefined,
  fallback: () => number,
): number => {
  if (
    typeof rendererSentenceIndex === "number" &&
    Number.isFinite(rendererSentenceIndex)
  ) {
    return Math.max(0, Math.floor(rendererSentenceIndex));
  }

  return fallback();
};

const normalizeMarkerText = (value: string) =>
  value.toLowerCase().trim().replace(/\s+/g, " ");

export const buildMarkerModeLookupInput = ({
  sourceId,
  sentenceIndex,
  text,
  sentence,
  now = Date.now(),
}: {
  sourceId: string;
  sentenceIndex: number;
  text: string;
  sentence: string;
  now?: number;
}): UpsertLookupInput | null => {
  const normalizedSourceId = sourceId.trim();
  const normalizedText = normalizeMarkerText(text);
  if (!normalizedSourceId || !normalizedText) {
    return null;
  }

  const safeSentenceIndex = Number.isFinite(sentenceIndex)
    ? Math.max(0, Math.floor(sentenceIndex))
    : 0;

  return {
    key: `temp:${normalizedSourceId}:${safeSentenceIndex}:${normalizedText}:${now}`,
    text: normalizedText,
    sentence,
    sentenceIndex: safeSentenceIndex,
    sourceId: normalizedSourceId,
  };
};

export const applyReadingMarkerTap = async ({
  lookup,
  wordWise,
  keepLearning,
  isCurrent,
  saveLookup,
  playPronunciation,
  trace,
}: {
  lookup: UpsertLookupInput;
  wordWise: Pick<ReadingWordWiseController, "reveal">;
  keepLearning?: () => Promise<boolean>;
  isCurrent: () => boolean;
  saveLookup: () => void;
  playPronunciation?: () => void;
  trace?: MobileWordWiseTrace;
}) => {
  if (playPronunciation && isCurrent()) playPronunciation();
  if (keepLearning && !(await keepLearning())) {
    trace?.record("keep-learning-declined");
    return;
  }
  if (!isCurrent()) {
    trace?.record("marker-stale");
    return;
  }
  saveLookup();
  if (trace) wordWise.reveal(lookup.text, lookup.sentence, trace);
  else wordWise.reveal(lookup.text, lookup.sentence);
};

export const openReadingDictionaryTap = ({
  accessToken,
  openLookup,
  openModal,
  primeSseHeader,
  lookup,
}: {
  accessToken: string;
  openLookup: ReadingDictionaryOpenLookup;
  openModal: () => void;
  primeSseHeader: (accessToken: string) => void;
  lookup: OpenLookupInput;
}) => {
  openModal();
  if (accessToken) {
    primeSseHeader(accessToken);
  }
  openLookup(lookup);
};

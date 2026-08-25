import type {
  FocusedSentenceLearningContextFocus,
  LearningContextSceneKind,
  LookupSelectionContext,
  MediaLearningContextFocus,
  PlaybackContext,
  ReadingLearningContextFocus,
  SentenceSnippetContext,
  TranscriptSegmentSnippetContext,
  VisualTextRegionLearningContextFocus,
} from "./types";
import { MAX_READING_RECENT_LOOKUPS } from "./limits";

const READING_WINDOW_SIZE = 10;
const MEDIA_WINDOW_RADIUS = 3;

export interface NormalizedSentenceInput {
  text: string;
  index?: number;
}

export interface NormalizedMediaSegmentInput extends NormalizedSentenceInput {
  startSeconds?: number;
  endSeconds?: number;
}

export function normalizeLearningContextText(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

function toNonNegativeInteger(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return undefined;
  }
  return Math.floor(value);
}

function toNonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

function normalizeSentences(
  sentences: ReadonlyArray<string | NormalizedSentenceInput>,
): SentenceSnippetContext[] {
  const normalized: SentenceSnippetContext[] = [];
  sentences.forEach((entry, offset) => {
    const text = normalizeLearningContextText(
      typeof entry === "string" ? entry : entry.text,
    );
    if (!text) return;
    normalized.push({
      index:
        typeof entry === "string"
          ? offset
          : (toNonNegativeInteger(entry.index) ?? offset),
      text,
    });
  });
  return normalized;
}

function findArrayPositionByIndex<T extends { index: number }>(
  entries: ReadonlyArray<T>,
  index: number | undefined,
): number | undefined {
  if (index === undefined) return undefined;
  const exact = entries.findIndex((entry) => entry.index === index);
  if (exact >= 0) return exact;
  return Math.min(entries.length - 1, Math.max(0, index));
}

function centeredWindow<T>(
  entries: ReadonlyArray<T>,
  anchorPosition: number,
  size: number,
): T[] {
  if (entries.length <= size) return [...entries];
  const start = Math.max(
    0,
    Math.min(entries.length - size, anchorPosition - Math.floor(size / 2)),
  );
  return entries.slice(start, start + size);
}

export interface BuildReadingLearningContextFocusInput {
  sentences: ReadonlyArray<string | NormalizedSentenceInput>;
  selectedLookup?: LookupSelectionContext;
  visibleRange?: { start: number; end: number } | null;
  mode?: "article" | "source" | "review" | string;
  recentLookups?: LookupSelectionContext[];
  sentenceCount?: number;
}

export function selectLatestReadingLookupHistory(
  lookups: ReadonlyArray<LookupSelectionContext> | undefined,
): LookupSelectionContext[] | undefined {
  if (!lookups) return undefined;

  return lookups
    .map((lookup, index) => {
      const timestamp = Date.parse(lookup.createdAt || "");
      return {
        lookup,
        index,
        timestamp: Number.isFinite(timestamp)
          ? timestamp
          : Number.NEGATIVE_INFINITY,
      };
    })
    .sort(
      (left, right) =>
        right.timestamp - left.timestamp || left.index - right.index,
    )
    .slice(0, MAX_READING_RECENT_LOOKUPS)
    .map(({ lookup }) => lookup);
}

export function buildReadingLearningContextFocus(
  input: BuildReadingLearningContextFocusInput,
): ReadingLearningContextFocus {
  const sentences = normalizeSentences(input.sentences);
  const selectedIndex = toNonNegativeInteger(
    input.selectedLookup?.sentenceIndex,
  );
  const visibleStart = toNonNegativeInteger(input.visibleRange?.start);
  const visibleEnd = toNonNegativeInteger(input.visibleRange?.end);
  const visibleRange =
    visibleStart !== undefined && visibleEnd !== undefined
      ? {
          start: Math.min(visibleStart, visibleEnd),
          end: Math.max(visibleStart, visibleEnd),
        }
      : undefined;
  const selectedPosition = findArrayPositionByIndex(sentences, selectedIndex);
  const visibleMidpoint =
    visibleRange === undefined
      ? undefined
      : Math.floor((visibleRange.start + visibleRange.end) / 2);
  const visiblePosition = findArrayPositionByIndex(sentences, visibleMidpoint);
  const anchorPosition =
    selectedPosition ?? visiblePosition ?? Math.min(sentences.length - 1, 0);
  const window = centeredWindow(
    sentences,
    Math.max(0, anchorPosition),
    READING_WINDOW_SIZE,
  );
  const currentSentence =
    selectedIndex !== undefined
      ? sentences.find((entry) => entry.index === selectedIndex)
      : visibleStart !== undefined
        ? sentences.find((entry) => entry.index === visibleStart)
        : undefined;

  return {
    type: "reading",
    mode: input.mode || "article",
    sentenceCount: Math.max(input.sentenceCount || 0, sentences.length),
    visibleRange,
    sentences: window,
    selectedLookup: input.selectedLookup,
    currentSentence,
    recentLookups: selectLatestReadingLookupHistory(input.recentLookups),
  };
}

export interface BuildMediaLearningContextFocusInput {
  sourceType?: "podcast" | "audiobook" | "video" | string;
  playback: PlaybackContext;
  activeSegmentIndex?: number;
  segments: ReadonlyArray<NormalizedMediaSegmentInput>;
  transcriptVisibleRange?: { start: number; end: number } | null;
  subtitleOffsetSeconds?: number;
  intensiveListening?: MediaLearningContextFocus["intensiveListening"];
  selectedLookup?: LookupSelectionContext;
  studyBasket?: MediaLearningContextFocus["studyBasket"];
}

export function buildMediaLearningContextFocus(
  input: BuildMediaLearningContextFocusInput,
): MediaLearningContextFocus {
  const segments: TranscriptSegmentSnippetContext[] = [];
  input.segments.forEach((entry, offset) => {
    const text = normalizeLearningContextText(entry.text);
    if (!text) return;
    const startSec = toNonNegativeNumber(entry.startSeconds);
    const endCandidate = toNonNegativeNumber(entry.endSeconds);
    segments.push({
      index: toNonNegativeInteger(entry.index) ?? offset,
      startSec,
      endSec:
        startSec !== undefined && endCandidate !== undefined
          ? Math.max(startSec, endCandidate)
          : endCandidate,
      text,
    });
  });
  const requestedIndex = toNonNegativeInteger(input.activeSegmentIndex) ?? 0;
  const activePosition =
    findArrayPositionByIndex(segments, requestedIndex) ?? 0;
  const activeSegment = segments[activePosition];
  const surroundingSegments = centeredWindow(
    segments,
    activePosition,
    MEDIA_WINDOW_RADIUS * 2 + 1,
  );

  return {
    type: "media",
    sourceType: input.sourceType,
    playback: {
      isPlaying: Boolean(input.playback.isPlaying),
      positionSec: toNonNegativeNumber(input.playback.positionSec),
      durationSec: toNonNegativeNumber(input.playback.durationSec),
      playbackRate: toNonNegativeNumber(input.playback.playbackRate),
    },
    activeSegment,
    surroundingSegments,
    transcriptVisibleRange: input.transcriptVisibleRange || undefined,
    subtitleOffsetMs:
      typeof input.subtitleOffsetSeconds === "number" &&
      Number.isFinite(input.subtitleOffsetSeconds)
        ? Math.round(input.subtitleOffsetSeconds * 1000)
        : undefined,
    intensiveListening: input.intensiveListening,
    selectedLookup: input.selectedLookup,
    studyBasket: input.studyBasket
      ? {
          count: Math.max(0, Math.floor(input.studyBasket.count || 0)),
          recentItems: input.studyBasket.recentItems.slice(0, 5),
        }
      : undefined,
  };
}

export interface BuildFocusedSentenceLearningContextFocusInput {
  kind: "sentence_study" | "review";
  sentences: ReadonlyArray<string | NormalizedSentenceInput>;
  currentSentenceIndex?: number;
  selectedLookup?: LookupSelectionContext;
  contextVisible?: boolean;
  session?: FocusedSentenceLearningContextFocus["session"];
  review?: FocusedSentenceLearningContextFocus["review"];
  help?: FocusedSentenceLearningContextFocus["help"];
}

export function buildFocusedSentenceLearningContextFocus(
  input: BuildFocusedSentenceLearningContextFocusInput,
): FocusedSentenceLearningContextFocus {
  const sentences = normalizeSentences(input.sentences);
  const requestedIndex = toNonNegativeInteger(input.currentSentenceIndex);
  const currentPosition =
    findArrayPositionByIndex(sentences, requestedIndex) ?? 0;
  const windowSize = input.kind === "review" ? 1 : 3;
  return {
    type: input.kind,
    sentences: centeredWindow(sentences, currentPosition, windowSize),
    currentSentence: sentences[currentPosition],
    selectedLookup: input.selectedLookup,
    contextVisible: input.contextVisible,
    session: input.session,
    review: input.review,
    help: input.help,
  };
}

export interface BuildVisualTextRegionLearningContextFocusInput {
  kind: "pdf" | "comic";
  pageIndex?: number;
  regionText?: string;
  selectedLookup?: LookupSelectionContext;
}

export function buildVisualTextRegionLearningContextFocus(
  input: BuildVisualTextRegionLearningContextFocusInput,
): VisualTextRegionLearningContextFocus {
  const text = normalizeLearningContextText(input.regionText);
  return {
    type: input.kind,
    pageIndex: toNonNegativeInteger(input.pageIndex),
    region: text ? { text } : undefined,
    selectedLookup: input.selectedLookup,
  };
}

export function isContextualLookupSceneKind(
  value: unknown,
): value is LearningContextSceneKind {
  return (
    value === "reading" ||
    value === "sentence_study" ||
    value === "podcast" ||
    value === "audiobook" ||
    value === "review" ||
    value === "pdf" ||
    value === "comic"
  );
}

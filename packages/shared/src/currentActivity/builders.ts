import { MAX_READING_RECENT_LOOKUPS } from "./limits";
import type {
  ActivitySceneKind,
  FocusedSentenceActivityState,
  LookupSelectionActivityState,
  MediaActivityState,
  PlaybackActivityState,
  ReadingActivityState,
  SentenceSnippetActivityState,
  TranscriptSegmentActivityState,
  VisualTextRegionActivityState,
} from "./types";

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

export function normalizeActivityText(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

function nonNegativeInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : undefined;
}

function nonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

function normalizeSentences(
  sentences: ReadonlyArray<string | NormalizedSentenceInput>,
): SentenceSnippetActivityState[] {
  const result: SentenceSnippetActivityState[] = [];
  sentences.forEach((entry, offset) => {
    const text = normalizeActivityText(
      typeof entry === "string" ? entry : entry.text,
    );
    if (!text) return;
    result.push({
      index:
        typeof entry === "string"
          ? offset
          : (nonNegativeInteger(entry.index) ?? offset),
      text,
    });
  });
  return result;
}

function positionByIndex<T extends { index: number }>(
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
  anchor: number,
  size: number,
): T[] {
  if (entries.length <= size) return [...entries];
  const start = Math.max(
    0,
    Math.min(entries.length - size, anchor - Math.floor(size / 2)),
  );
  return entries.slice(start, start + size);
}

export interface BuildReadingActivityStateInput {
  sentences: ReadonlyArray<string | NormalizedSentenceInput>;
  selectedLookup?: LookupSelectionActivityState;
  visibleRange?: { start: number; end: number } | null;
  mode?: "article" | "source" | "review" | string;
  recentLookups?: LookupSelectionActivityState[];
  sentenceCount?: number;
}

export function selectLatestReadingLookupHistory(
  lookups: ReadonlyArray<LookupSelectionActivityState> | undefined,
): LookupSelectionActivityState[] | undefined {
  if (!lookups) return undefined;
  return lookups
    .map((lookup, index) => {
      const parsed = Date.parse(lookup.createdAt || "");
      return {
        lookup,
        index,
        timestamp: Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY,
      };
    })
    .sort(
      (left, right) =>
        right.timestamp - left.timestamp || left.index - right.index,
    )
    .slice(0, MAX_READING_RECENT_LOOKUPS)
    .map(({ lookup }) => lookup);
}

export function buildReadingActivityState(
  input: BuildReadingActivityStateInput,
): ReadingActivityState {
  const sentences = normalizeSentences(input.sentences);
  const selectedIndex = nonNegativeInteger(input.selectedLookup?.sentenceIndex);
  const visibleStart = nonNegativeInteger(input.visibleRange?.start);
  const visibleEnd = nonNegativeInteger(input.visibleRange?.end);
  const visibleRange =
    visibleStart !== undefined && visibleEnd !== undefined
      ? {
          start: Math.min(visibleStart, visibleEnd),
          end: Math.max(visibleStart, visibleEnd),
        }
      : undefined;
  const selectedPosition = positionByIndex(sentences, selectedIndex);
  const visibleMidpoint = visibleRange
    ? Math.floor((visibleRange.start + visibleRange.end) / 2)
    : undefined;
  const visiblePosition = positionByIndex(sentences, visibleMidpoint);
  const anchor = selectedPosition ?? visiblePosition ?? 0;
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
    sentences: centeredWindow(
      sentences,
      Math.max(0, anchor),
      READING_WINDOW_SIZE,
    ),
    selectedLookup: input.selectedLookup,
    currentSentence,
    recentLookups: selectLatestReadingLookupHistory(input.recentLookups),
  };
}

export interface BuildMediaActivityStateInput {
  sourceType?: "podcast" | "audiobook" | "video" | string;
  playback: PlaybackActivityState;
  activeSegmentIndex?: number;
  segments: ReadonlyArray<NormalizedMediaSegmentInput>;
  transcriptVisibleRange?: { start: number; end: number } | null;
  subtitleOffsetSeconds?: number;
  intensiveListening?: MediaActivityState["intensiveListening"];
  selectedLookup?: LookupSelectionActivityState;
  studyBasket?: MediaActivityState["studyBasket"];
}

export function buildMediaActivityState(
  input: BuildMediaActivityStateInput,
): MediaActivityState {
  const segments: TranscriptSegmentActivityState[] = [];
  input.segments.forEach((entry, offset) => {
    const text = normalizeActivityText(entry.text);
    if (!text) return;
    const startSec = nonNegativeNumber(entry.startSeconds);
    const endCandidate = nonNegativeNumber(entry.endSeconds);
    segments.push({
      index: nonNegativeInteger(entry.index) ?? offset,
      startSec,
      endSec:
        startSec !== undefined && endCandidate !== undefined
          ? Math.max(startSec, endCandidate)
          : endCandidate,
      text,
    });
  });
  const requestedIndex = nonNegativeInteger(input.activeSegmentIndex) ?? 0;
  const activePosition = positionByIndex(segments, requestedIndex) ?? 0;
  return {
    type: "media",
    sourceType: input.sourceType,
    playback: {
      isPlaying: Boolean(input.playback.isPlaying),
      positionSec: nonNegativeNumber(input.playback.positionSec),
      durationSec: nonNegativeNumber(input.playback.durationSec),
      playbackRate: nonNegativeNumber(input.playback.playbackRate),
    },
    activeSegment: segments[activePosition],
    surroundingSegments: centeredWindow(
      segments,
      activePosition,
      MEDIA_WINDOW_RADIUS * 2 + 1,
    ),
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

export interface BuildFocusedSentenceActivityStateInput {
  kind: "sentence_study" | "review";
  sentences: ReadonlyArray<string | NormalizedSentenceInput>;
  currentSentenceIndex?: number;
  selectedLookup?: LookupSelectionActivityState;
  contextVisible?: boolean;
  session?: FocusedSentenceActivityState["session"];
  review?: FocusedSentenceActivityState["review"];
  help?: FocusedSentenceActivityState["help"];
}

export function buildFocusedSentenceActivityState(
  input: BuildFocusedSentenceActivityStateInput,
): FocusedSentenceActivityState {
  const sentences = normalizeSentences(input.sentences);
  const requestedIndex = nonNegativeInteger(input.currentSentenceIndex);
  const currentPosition = positionByIndex(sentences, requestedIndex) ?? 0;
  return {
    type: input.kind,
    sentences: centeredWindow(
      sentences,
      currentPosition,
      input.kind === "review" ? 1 : 3,
    ),
    currentSentence: sentences[currentPosition],
    selectedLookup: input.selectedLookup,
    contextVisible: input.contextVisible,
    session: input.session,
    review: input.review,
    help: input.help,
  };
}

export interface BuildVisualTextRegionActivityStateInput {
  kind: "pdf" | "comic";
  pageIndex?: number;
  regionText?: string;
  selectedLookup?: LookupSelectionActivityState;
}

export function buildVisualTextRegionActivityState(
  input: BuildVisualTextRegionActivityStateInput,
): VisualTextRegionActivityState {
  const text = normalizeActivityText(input.regionText);
  return {
    type: input.kind,
    pageIndex: nonNegativeInteger(input.pageIndex),
    region: text ? { text } : undefined,
    selectedLookup: input.selectedLookup,
  };
}

export function isActivitySceneKind(
  value: unknown,
): value is ActivitySceneKind {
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

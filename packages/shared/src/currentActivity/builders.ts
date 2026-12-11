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

interface PreparedEntries<T> {
  entries: T[];
  firstPositionByIndex: Map<number, number>;
}

type SentenceSnapshot = ReadonlyArray<string | NormalizedSentenceInput>;
const sentenceSnapshots = new WeakMap<
  SentenceSnapshot,
  PreparedEntries<SentenceSnippetActivityState>
>();
const mediaSnapshots = new WeakMap<
  ReadonlyArray<NormalizedMediaSegmentInput>,
  PreparedEntries<TranscriptSegmentActivityState>
>();

function appendEntry<T extends { index: number }>(
  prepared: PreparedEntries<T>,
  entry: T,
): void {
  // Explicit indices can be sparse or duplicated. Preserve find/findIndex's
  // first-match rule rather than treating a sentence index as an array offset.
  if (!prepared.firstPositionByIndex.has(entry.index)) {
    prepared.firstPositionByIndex.set(entry.index, prepared.entries.length);
  }
  prepared.entries.push(entry);
}

function normalizeSentences(
  sentences: SentenceSnapshot,
): PreparedEntries<SentenceSnippetActivityState> {
  const cached = sentenceSnapshots.get(sentences);
  if (cached) return cached;
  const prepared: PreparedEntries<SentenceSnippetActivityState> = {
    entries: [],
    firstPositionByIndex: new Map(),
  };
  sentences.forEach((entry, offset) => {
    const text = normalizeActivityText(
      typeof entry === "string" ? entry : entry.text,
    );
    if (!text) return;
    appendEntry(prepared, {
      index:
        typeof entry === "string"
          ? offset
          : (nonNegativeInteger(entry.index) ?? offset),
      text,
    });
  });
  sentenceSnapshots.set(sentences, prepared);
  return prepared;
}

function normalizeMediaSegments(
  segments: ReadonlyArray<NormalizedMediaSegmentInput>,
): PreparedEntries<TranscriptSegmentActivityState> {
  const cached = mediaSnapshots.get(segments);
  if (cached) return cached;
  const prepared: PreparedEntries<TranscriptSegmentActivityState> = {
    entries: [],
    firstPositionByIndex: new Map(),
  };
  segments.forEach((entry, offset) => {
    const text = normalizeActivityText(entry.text);
    if (!text) return;
    const startSec = nonNegativeNumber(entry.startSeconds);
    const endCandidate = nonNegativeNumber(entry.endSeconds);
    appendEntry(prepared, {
      index: nonNegativeInteger(entry.index) ?? offset,
      startSec,
      endSec:
        startSec !== undefined && endCandidate !== undefined
          ? Math.max(startSec, endCandidate)
          : endCandidate,
      text,
    });
  });
  mediaSnapshots.set(segments, prepared);
  return prepared;
}

function positionByIndex<T>(
  prepared: PreparedEntries<T>,
  index: number | undefined,
): number | undefined {
  if (index === undefined) return undefined;
  return (
    prepared.firstPositionByIndex.get(index) ??
    Math.min(prepared.entries.length - 1, Math.max(0, index))
  );
}

function copyEntry<T extends object>(entry: T | undefined): T | undefined {
  return entry ? { ...entry } : undefined;
}

function centeredWindow<T extends object>(
  entries: ReadonlyArray<T>,
  anchor: number,
  size: number,
): T[] {
  const start = Math.max(
    0,
    Math.min(entries.length - size, anchor - Math.floor(size / 2)),
  );
  // Public state remains independently mutable; never expose cached entries.
  return entries.slice(start, start + size).map((entry) => ({ ...entry }));
}

export interface BuildReadingActivityStateInput {
  /** Immutable article snapshot; replace the array when text/indices change. */
  sentences: ReadonlyArray<string | NormalizedSentenceInput>;
  selectedLookup?: LookupSelectionActivityState;
  visibleRange?: { start: number; end: number } | null;
  focusedSentenceIndex?: number;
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
  const prepared = normalizeSentences(input.sentences);
  const sentences = prepared.entries;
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
  const selectedPosition = positionByIndex(prepared, selectedIndex);
  const visibleMidpoint = visibleRange
    ? Math.floor((visibleRange.start + visibleRange.end) / 2)
    : undefined;
  const visiblePosition = positionByIndex(prepared, visibleMidpoint);
  const anchor = selectedPosition ?? visiblePosition ?? 0;
  const currentIndex = selectedIndex ?? nonNegativeInteger(input.focusedSentenceIndex) ?? visibleStart;
  const currentPosition =
    currentIndex === undefined
      ? undefined
      : prepared.firstPositionByIndex.get(currentIndex);
  const currentSentence = copyEntry(
    currentPosition === undefined ? undefined : sentences[currentPosition],
  );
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
  /** Immutable transcript snapshot; replace the array when entries change. */
  segments: ReadonlyArray<NormalizedMediaSegmentInput>;
  transcriptVisibility?: MediaActivityState["transcriptVisibility"];
  manuallyRevealedSegmentIndexes?: ReadonlySet<number>;
  replayRevealedSegmentIndexes?: ReadonlySet<number>;
  transcriptVisibleRange?: { start: number; end: number } | null;
  subtitleOffsetSeconds?: number;
  intensiveListening?: MediaActivityState["intensiveListening"];
  selectedLookup?: LookupSelectionActivityState;
  studyBasket?: MediaActivityState["studyBasket"];
}

export function buildMediaActivityState(
  input: BuildMediaActivityStateInput,
): MediaActivityState {
  const prepared = normalizeMediaSegments(input.segments);
  const segments = prepared.entries;
  const requestedIndex = nonNegativeInteger(input.activeSegmentIndex) ?? 0;
  const activePosition = positionByIndex(prepared, requestedIndex) ?? 0;
  // Visibility belongs to the current presentation, never the cached transcript.
  // Annotate only the bounded Consumer window, not the full reveal collection.
  const withVisibility = (segment: TranscriptSegmentActivityState) =>
    input.transcriptVisibility === undefined
      ? segment
      : {
          ...segment,
          textVisible:
            input.transcriptVisibility === "show" ||
            Boolean(input.manuallyRevealedSegmentIndexes?.has(segment.index)) ||
            Boolean(input.replayRevealedSegmentIndexes?.has(segment.index)),
        };
  const activeSegment = copyEntry(segments[activePosition]);
  return {
    type: "media",
    sourceType: input.sourceType,
    playback: {
      isPlaying: Boolean(input.playback.isPlaying),
      positionSec: nonNegativeNumber(input.playback.positionSec),
      durationSec: nonNegativeNumber(input.playback.durationSec),
      playbackRate: nonNegativeNumber(input.playback.playbackRate),
    },
    activeSegment: activeSegment ? withVisibility(activeSegment) : undefined,
    surroundingSegments: centeredWindow(
      segments,
      activePosition,
      MEDIA_WINDOW_RADIUS * 2 + 1,
    ).map(withVisibility),
    transcriptVisibility: input.transcriptVisibility,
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
  /** Immutable sentence snapshot, shared with Reading preparation. */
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
  const prepared = normalizeSentences(input.sentences);
  const sentences = prepared.entries;
  const requestedIndex = nonNegativeInteger(input.currentSentenceIndex);
  const currentPosition = positionByIndex(prepared, requestedIndex) ?? 0;
  return {
    type: input.kind,
    sentences: centeredWindow(
      sentences,
      currentPosition,
      input.kind === "review" ? 1 : 3,
    ),
    currentSentence: copyEntry(sentences[currentPosition]),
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

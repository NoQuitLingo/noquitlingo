import type {
  LearningContextSurface,
  LookupSelectionContext,
  MediaLearningContextFocus,
  PlaybackContext,
  StudyBasketItemContext,
  TranscriptSegmentSnippetContext,
} from "@lumoralingo/shared";

interface MediaContentInput {
  id?: string | number;
  title?: string;
  metadata?: Record<string, unknown>;
}

interface MediaSegmentInput {
  index: number;
  text?: string;
  sentences?: string[];
  startTime?: number;
  endTime?: number;
}

export interface BuildMediaLearningContextSurfaceInput {
  sourceType?: "podcast" | "audiobook" | "video" | string;
  contentId?: string;
  content?: MediaContentInput | null;
  playback: PlaybackContext;
  activeSegmentIndex: number;
  segments: MediaSegmentInput[];
  transcriptVisibleRange?: { start: number; end: number } | null;
  subtitleOffsetSeconds?: number;
  intensiveListening?: MediaLearningContextFocus["intensiveListening"];
  selectedLookup?: LookupSelectionContext;
  studyBasket?: {
    count: number;
    recentItems: StudyBasketItemContext[];
  };
  updatedAt?: string;
}

function segmentText(segment: MediaSegmentInput): string {
  const sentenceText = (segment.sentences || [])
    .map((sentence) => sentence.trim())
    .filter(Boolean)
    .join(" ");
  return (sentenceText || segment.text || "").replace(/\s+/g, " ").trim();
}

function toSnippet(
  segment: MediaSegmentInput,
): TranscriptSegmentSnippetContext {
  return {
    index: segment.index,
    startSec:
      typeof segment.startTime === "number" && Number.isFinite(segment.startTime)
        ? segment.startTime
        : undefined,
    endSec:
      typeof segment.endTime === "number" && Number.isFinite(segment.endTime)
        ? segment.endTime
        : undefined,
    text: segmentText(segment),
  };
}

function getResourceType(sourceType: string | undefined): string {
  if (sourceType === "podcast") return "podcast_episode";
  if (sourceType === "audiobook") return "audiobook_chapter";
  return sourceType || "media";
}

export function buildMediaLearningContextSurface(
  input: BuildMediaLearningContextSurfaceInput,
): LearningContextSurface | null {
  const contentId = String(
    input.content?.metadata?.episode_id ||
      input.content?.id ||
      input.contentId ||
      "",
  );
  if (!contentId) return null;

  const activeIndex = Math.max(0, Math.floor(input.activeSegmentIndex || 0));
  const start = Math.max(0, activeIndex - 3);
  const end = Math.min(input.segments.length - 1, activeIndex + 3);
  const surroundingSegments =
    input.segments.length > 0
      ? input.segments.slice(start, end + 1).map(toSnippet)
      : [];
  const activeSegment =
    input.segments.find((segment) => segment.index === input.activeSegmentIndex) ||
    input.segments[activeIndex];
  const title = input.content?.title || `${input.sourceType || "Media"} ${contentId}`;
  const feedTitle =
    typeof input.content?.metadata?.feed_title === "string"
      ? input.content.metadata.feed_title
      : undefined;

  return {
    id: "web:unified-player",
    platform: "web",
    kind: "media",
    title,
    priority: 50,
    updatedAt: input.updatedAt || new Date().toISOString(),
    resource: {
      type: getResourceType(input.sourceType),
      id: contentId,
      title,
      sourceTitle: feedTitle,
    },
    focus: {
      type: "media",
      sourceType: input.sourceType,
      playback: {
        isPlaying: Boolean(input.playback.isPlaying),
        positionSec: input.playback.positionSec,
        durationSec: input.playback.durationSec,
        playbackRate: input.playback.playbackRate,
      },
      activeSegment: activeSegment ? toSnippet(activeSegment) : undefined,
      surroundingSegments,
      transcriptVisibleRange: input.transcriptVisibleRange || undefined,
      subtitleOffsetMs:
        typeof input.subtitleOffsetSeconds === "number"
          ? Math.round(input.subtitleOffsetSeconds * 1000)
          : undefined,
      intensiveListening: input.intensiveListening,
      selectedLookup: input.selectedLookup,
      studyBasket: input.studyBasket
        ? {
            count: input.studyBasket.count,
            recentItems: input.studyBasket.recentItems.slice(0, 5),
          }
        : undefined,
    },
  };
}

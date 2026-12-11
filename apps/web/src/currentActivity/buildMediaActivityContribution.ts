import {
  createMediaActivityContribution,
  type ActivityContributionV1,
  type LookupSelectionActivityState,
  type MediaActivityState,
  type NormalizedMediaSegmentInput,
  type PlaybackActivityState,
  type StudyBasketItemActivityState,
} from "@lumoralingo/shared/current-activity";
import { getActivityPlatform } from "./platform";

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
export interface BuildMediaActivityContributionInput {
  sourceType?: "podcast" | "audiobook" | "video" | string;
  contentId?: string;
  content?: MediaContentInput | null;
  playback: PlaybackActivityState;
  activeSegmentIndex: number;
  segments: MediaSegmentInput[];
  transcriptVisibility?: MediaActivityState["transcriptVisibility"];
  manuallyRevealedSegmentIndexes?: ReadonlySet<number>;
  replayRevealedSegmentIndexes?: ReadonlySet<number>;
  transcriptVisibleRange?: { start: number; end: number } | null;
  subtitleOffsetSeconds?: number;
  intensiveListening?: MediaActivityState["intensiveListening"];
  selectedLookup?: LookupSelectionActivityState;
  studyBasket?: { count: number; recentItems: StudyBasketItemActivityState[] };
  updatedAt?: string;
}
function segmentText(segment: MediaSegmentInput): string {
  return ((segment.sentences || []).join(" ") || segment.text || "")
    .replace(/\s+/g, " ")
    .trim();
}
// The player supplies immutable segment snapshots. Keep the adapter's array
// identity too, otherwise the shared normalizer's WeakMap is defeated every tick.
const segmentSnapshots = new WeakMap<
  MediaSegmentInput[],
  NormalizedMediaSegmentInput[]
>();
function prepareSegments(
  segments: MediaSegmentInput[],
): NormalizedMediaSegmentInput[] {
  const cached = segmentSnapshots.get(segments);
  if (cached) return cached;
  const prepared = segments.map((segment) => ({
    index: segment.index,
    text: segmentText(segment),
    startSeconds: segment.startTime,
    endSeconds: segment.endTime,
  }));
  segmentSnapshots.set(segments, prepared);
  return prepared;
}
function resourceType(sourceType: string | undefined): string {
  if (sourceType === "podcast") return "podcast_episode";
  if (sourceType === "audiobook") return "audiobook_chapter";
  return sourceType || "media";
}
export function buildMediaActivityContribution(
  input: BuildMediaActivityContributionInput,
): ActivityContributionV1 | null {
  const parentContentId = String(input.contentId || input.content?.id || "");
  const contentId = String(
    (input.sourceType === "audiobook"
      ? input.content?.metadata?.track_id
      : input.content?.metadata?.episode_id) ||
      input.content?.id ||
      input.contentId ||
      "",
  );
  if (!contentId) return null;
  const title =
    input.content?.title || `${input.sourceType || "Media"} ${contentId}`;
  const feedTitle =
    typeof input.content?.metadata?.feed_title === "string"
      ? input.content.metadata.feed_title
      : undefined;
  const revision =
    input.sourceType === "audiobook"
      ? input.content?.metadata?.subtitle_revision
      : input.content?.metadata?.transcript_revision;
  return createMediaActivityContribution({
    id: "web:unified-player",
    platform: getActivityPlatform(),
    title,
    priority: 50,
    updatedAt: input.updatedAt,
    resource: {
      type: resourceType(input.sourceType),
      id: contentId,
      title,
      sourceId: input.sourceType === "audiobook" ? parentContentId : undefined,
      sourceTitle: feedTitle,
      revision: typeof revision === "string" ? revision : undefined,
    },
    sourceType: input.sourceType,
    playback: input.playback,
    activeSegmentIndex: input.activeSegmentIndex,
    segments: prepareSegments(input.segments),
    transcriptVisibility: input.transcriptVisibility,
    manuallyRevealedSegmentIndexes: input.manuallyRevealedSegmentIndexes,
    replayRevealedSegmentIndexes: input.replayRevealedSegmentIndexes,
    transcriptVisibleRange: input.transcriptVisibleRange,
    subtitleOffsetSeconds: input.subtitleOffsetSeconds,
    intensiveListening: input.intensiveListening,
    selectedLookup: input.selectedLookup,
    studyBasket: input.studyBasket,
  });
}

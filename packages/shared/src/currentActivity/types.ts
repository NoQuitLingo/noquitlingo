import type { MessageDescriptor } from "@lumoralingo/i18n";

export type ActivityPlatform = "web" | "mobile" | "desktop";

export type ActivitySceneKind =
  | "reading"
  | "sentence_study"
  | "podcast"
  | "audiobook"
  | "review"
  | "pdf"
  | "comic";

export type ActivityRole = "primary" | "companion" | "ambient";

export type ActivityAttention = "focused" | "visible" | "background" | "stale";

export interface ActivityResourceRef {
  learningLanguage?:
    import("@lumoralingo/language-core").LearningLanguage | null;
  type:
    | "article"
    | "source"
    | "collection"
    | "podcast_episode"
    | "audiobook_chapter"
    | "pdf"
    | "comic"
    | "review_set"
    | string;
  id?: string;
  title?: string;
  sourceId?: string;
  sourceTitle?: string;
  revision?: string;
  collectionId?: string;
  collectionTitle?: string;
}

export interface RouteActivityState {
  type: "route";
  pathname: string;
  search?: Record<string, string>;
  routeKind?: string;
  routeName?: string;
}

export interface ContinueItemActivityState {
  id: string;
  title?: string;
  resourceType?: string;
  progress?: number;
  lastPositionLabel?: string;
}

export interface SourcePreviewActivityState {
  id: string;
  title?: string;
  type?: string;
  shortDescription?: string;
  itemCount?: number;
  progressLabel?: string;
}

export interface NavigationActivityState {
  type: "navigation";
  view: "home" | "collection" | "source" | "search" | string;
  activeCollection?: { id: string; title?: string };
  activeSource?: { id: string; title?: string; type?: string };
  collectionCounts?: {
    total?: number;
    active?: number;
    completed?: number;
    inProgress?: number;
  };
  continueItems: ContinueItemActivityState[];
  sourcePreviews: SourcePreviewActivityState[];
  loading?: boolean;
  error?: boolean;
}

export interface SentenceSnippetActivityState {
  index: number;
  text: string;
  startOffset?: number;
  endOffset?: number;
}

export interface LookupSelectionActivityState {
  term: string;
  keyWord?: string;
  sentenceIndex?: number;
  sentenceText?: string;
  sourceId?: string;
  createdAt?: string;
}

export interface ReadingActivityState {
  type: "reading";
  mode?: "article" | "source" | "review" | string;
  sentenceCount?: number;
  visibleRange?: { start: number; end: number };
  sentences: SentenceSnippetActivityState[];
  selectedLookup?: LookupSelectionActivityState;
  currentSentence?: SentenceSnippetActivityState;
  recentLookups?: LookupSelectionActivityState[];
}

export interface PlaybackActivityState {
  isPlaying: boolean;
  positionSec?: number;
  durationSec?: number;
  playbackRate?: number;
}

export interface TranscriptSegmentActivityState {
  index: number;
  startSec?: number;
  endSec?: number;
  text: string;
  /** Whether the learner can currently read this text in the transcript UI. */
  textVisible?: boolean;
}

export interface StudyBasketItemActivityState {
  id: string;
  term?: string;
  sentenceIndex?: number;
  createdAt?: string;
}

export interface MediaActivityState {
  type: "media";
  sourceType?: "podcast" | "audiobook" | "video" | string;
  playback: PlaybackActivityState;
  activeSegment?: TranscriptSegmentActivityState;
  surroundingSegments: TranscriptSegmentActivityState[];
  transcriptVisibility?: "mask" | "show";
  transcriptVisibleRange?: { start: number; end: number };
  subtitleOffsetMs?: number;
  intensiveListening?: {
    enabled?: boolean;
    focusedSegmentIndex?: number;
    loopMode?: boolean;
  };
  selectedLookup?: LookupSelectionActivityState;
  studyBasket?: {
    count: number;
    recentItems: StudyBasketItemActivityState[];
  };
}

export type LiveCaptionActivityStatus =
  | "idle"
  | "connecting"
  | "listening"
  | "synced"
  | "paused"
  | "stopping"
  | "error";

export interface PodcastPlaybackActivityState {
  type: "podcast_playback";
  playback: PlaybackActivityState;
  currentEpisode?: {
    id: string;
    title?: string;
    feedTitle?: string;
  };
  playbackSource?: {
    mode: "single" | "channel" | "playlist" | string;
    id?: string;
    title?: string;
    entryPoint?: string;
    orderMode?: "ordered" | "shuffle";
    filter?: { progress?: string; query?: string };
  };
  queue?: {
    currentIndex?: number;
    itemCount?: number;
    complete: boolean;
    items: Array<{
      index: number;
      episodeId: string;
      title?: string;
      feedId?: string;
      feedTitle?: string;
    }>;
  };
  liveCaptions?: {
    enabled: boolean;
    status: LiveCaptionActivityStatus;
    source?: "prepared" | "realtime";
    partialText?: string;
    recentText?: string[];
  };
}

export type PodcastBackgroundTaskStage =
  "queued" | "downloading" | "paused" | "transcribing" | "saving";

export interface PodcastBackgroundTaskActivity {
  id: string;
  kind: "download" | "transcription";
  platform: ActivityPlatform;
  sourceId: string;
  resource: ActivityResourceRef;
  stage: PodcastBackgroundTaskStage;
  progress?: number;
  operation?: "download" | "transcribe" | "retranscribe";
  startedAt: string;
  updatedAt: string;
}

export interface SemanticBackgroundTaskActivity {
  id: string;
  domain: "visual" | "library";
  activity: "content_ocr" | "content_index";
  platform: ActivityPlatform;
  sourceId: string;
  resource: ActivityResourceRef;
  stage: "queued" | "processing" | "saving";
  progress?: number;
  operation: "ocr" | "refresh_index";
  startedAt: string;
  updatedAt: string;
}

export interface PodcastTasksActivityState {
  type: "podcast_tasks";
  tasks: PodcastBackgroundTaskActivity[];
}

export interface FocusedSentenceActivityState {
  type: "sentence_study" | "review";
  sentences: SentenceSnippetActivityState[];
  currentSentence?: SentenceSnippetActivityState;
  selectedLookup?: LookupSelectionActivityState;
  contextVisible?: boolean;
  session?: {
    id?: string;
    current: number;
    total: number;
    completed?: number;
    mode?: string;
  };
  review?: {
    phase: "answering" | "assistance" | "answered";
    selectedAction?: string;
    contextVisible: boolean;
  };
  help?: {
    active: boolean;
    stage?: string | number;
    kind?: string;
    loading?: boolean;
  };
}

export interface VisualTextRegionActivityState {
  type: "pdf" | "comic";
  pageIndex?: number;
  region?: { text: string };
  selectedLookup?: LookupSelectionActivityState;
}

export interface GenericActivityState {
  type: "generic";
  kind?: string;
  data?: Record<string, unknown>;
}

export type ActivityState =
  | RouteActivityState
  | NavigationActivityState
  | ReadingActivityState
  | MediaActivityState
  | PodcastPlaybackActivityState
  | PodcastTasksActivityState
  | FocusedSentenceActivityState
  | VisualTextRegionActivityState
  | GenericActivityState;

/** Internal source contribution. Consumers receive ActivitySnapshotV1 instead. */
export interface ActivityContributionV1 {
  id: string;
  platform: ActivityPlatform;
  domain: string;
  activity: string;
  title?: string;
  priority: number;
  updatedAt: string;
  resource?: ActivityResourceRef;
  state?: ActivityState;
  metadata?: Record<string, unknown>;
}

export interface RegisteredActivitySourceV1 {
  ownerId: string;
  contribution: ActivityContributionV1;
  role: ActivityRole;
  attention: ActivityAttention;
  signature?: string;
  updatedAt: string;
}

export interface ActivitySourceRefV1 {
  producerId: string;
  producerInstanceId?: string;
  sourceId: string;
  platform: ActivityPlatform | string;
  role: ActivityRole;
  attention: ActivityAttention;
}

export interface ActivitySnapshotV1 {
  domain: string;
  activity: string;
  title?: string;
  source: ActivitySourceRefV1;
  resource?: ActivityResourceRef;
  state?: ActivityState;
  updatedAt: string;
}

export type ActivitySemanticTypeV1 = `${string}.${string}.v${number}`;
export type ActivityFactProjection =
  | "recent_action"
  | "pattern_input"
  | "recent_action_and_pattern"
  | "diagnostic"
  | "none";

/** Internal confirmed fact. It is transported between trusted runtimes, not exposed as the Consumer model. */
export interface ActivityFactV1 {
  id: string;
  type: ActivitySemanticTypeV1;
  domain: string;
  occurredAt: string;
  sourceId: string;
  sessionId?: string;
  sequence?: number;
  resource?: ActivityResourceRef;
  projection: ActivityFactProjection;
  payload?: Record<string, unknown>;
}

interface RecentActivityItemBaseV1 {
  id: string;
  type: ActivitySemanticTypeV1;
  domain: string;
  startedAt: string;
  updatedAt: string;
  expiresAt?: string;
  resource?: ActivityResourceRef;
  /**
   * Bounded domain-owned semantic parameters for Consumers, including Agents.
   * A future Tool maps explicitly required fields into its typed Domain Capability
   * input or resolves more data through a domain read operation; it must not parse
   * narration or depend on Advanced diagnostics.
   */
  payload?: Record<string, unknown>;
}

/** A single authoritative operation projected into the bounded recent window. */
export interface RecentActivityActionV1 extends RecentActivityItemBaseV1 {
  kind: "action";
}

/** A deterministic short-lived pattern derived from multiple confirmed Facts. */
export interface RecentActivityPatternV1 extends RecentActivityItemBaseV1 {
  kind: "pattern";
}

export type RecentActivityItemV1 =
  RecentActivityActionV1 | RecentActivityPatternV1;

export interface OngoingActivityV1 {
  primary?: ActivitySnapshotV1;
  companions: ActivitySnapshotV1[];
}

export interface ActivityContextFreshnessV1 {
  updatedAt: string;
  stale: boolean;
  staleSourceIds: string[];
}

/** The only Consumer-facing real-time activity model. */
export interface CurrentActivityContextV1 {
  version: 1;
  revision: number;
  generatedAt: string;
  ongoing: OngoingActivityV1;
  recent: RecentActivityItemV1[];
  freshness: ActivityContextFreshnessV1;
}

export interface CurrentActivityLimits {
  recentFacts: number;
  recentItems: number;
  companions: number;
  dashboardContinueItems: number;
  dashboardSourcePreviews: number;
  readingSentences: number;
  mediaSegments: number;
  textFieldChars: number;
  consumerTextChars: number;
  genericArrayItems: number;
}

export interface CurrentActivityDebugStats {
  revision: number;
  sourceCount: number;
  recentFactCount: number;
  recentItemCount: number;
  lastUpdateReason?: string;
  lastUpdatedOwnerId?: string;
  lastDroppedFieldCount?: number;
  approximateContextJsonSize?: number;
}

export interface CurrentActivityTransportSnapshotV1 {
  revision: number;
  sources: RegisteredActivitySourceV1[];
  recentFacts: ActivityFactV1[];
  diagnostics: {
    droppedFieldCount: number;
    approximateJsonSize: number;
    lastUpdateReason?: string;
  };
}

export interface ActivityProducerIdentityV1 {
  id: "desktop-renderer" | string;
  instanceId: string;
  platform: "desktop" | "browser" | "os" | string;
  version?: string;
}

export interface ActivityProducerFrameBaseV1 {
  protocolVersion: 1;
  producer: ActivityProducerIdentityV1;
  seq: number;
  sentAt: string;
  diagnostics?: {
    droppedFieldCount?: number;
    approximateJsonSize?: number;
  };
}

export type ActivityProducerFrameV1 = ActivityProducerFrameBaseV1 &
  (
    | {
        kind: "snapshot";
        sources: RegisteredActivitySourceV1[];
        recentFacts: ActivityFactV1[];
      }
    | { kind: "heartbeat" }
    | { kind: "disconnect" }
  );

export interface HubActivitySourceV1 extends RegisteredActivitySourceV1 {
  producerId: string;
  producerInstanceId: string;
  receivedAt: string;
}

export interface HubActivityFactV1 extends ActivityFactV1 {
  producerId: string;
  producerInstanceId: string;
  receivedAt: string;
}

export type ActivityProducerHealthV1 = "active" | "stale" | "disconnected";

export interface ActivityHubProducerStateV1 {
  id: string;
  instanceId: string;
  platform: string;
  version?: string;
  lastSeq: number;
  lastSeenAt: string;
  health: ActivityProducerHealthV1;
  sourceCount: number;
  sequenceGapCount: number;
  droppedFrameCount: number;
  sanitizerDroppedFieldCount: number;
}

export interface ActivityHubDiagnosticsV1 {
  rejectedFrameCount: number;
  sizeRejectionCount: number;
  producerLimitFrameCount: number;
  duplicateFrameCount: number;
  retiredInstanceFrameCount: number;
  sequenceGapCount: number;
  droppedFactCount: number;
  sanitizerDroppedFieldCount: number;
  invalidFactCount: number;
  lastRejectionReason?: string;
}

export interface ActivityCoverageGapV1 {
  active: boolean;
  kind?: "route_only" | "missing_detail_source";
  detectedAt?: string;
  routePathname?: string;
  expectedSourceId?: string;
  message?: string;
}

export interface ActivityHubSnapshotV1 {
  version: 1;
  generatedAt: string;
  context: CurrentActivityContextV1;
  sources: HubActivitySourceV1[];
  recentFacts: HubActivityFactV1[];
  patterns: RecentActivityPatternV1[];
  producers: ActivityHubProducerStateV1[];
  diagnostics: ActivityHubDiagnosticsV1;
  coverageGap: ActivityCoverageGapV1;
}

export interface ActivityNarrationItemV1 {
  id: string;
  kind: "ongoing_activity" | "recent_activity" | "diagnostic";
  /** Locale-neutral presentation contract resolved by the consuming surface. */
  message: MessageDescriptor;
  priority: number;
  createdAt: string;
  expiresAt: string;
  sourceRefs: string[];
}

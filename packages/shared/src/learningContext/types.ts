export type LearningContextPlatform = "web" | "mobile" | "desktop";

export type LearningContextSceneKind =
  | "reading"
  | "sentence_study"
  | "podcast"
  | "audiobook"
  | "review"
  | "pdf"
  | "comic";

export type LearningContextSurfaceKind =
  | "route"
  | "nav"
  | "reading"
  | "media"
  | "global_media"
  | "sentence_study"
  | "pdf"
  | "comic"
  | "voice"
  | "review"
  | "scenario"
  | string;

export type LearningContextRole = "primary" | "companion" | "ambient";

export type LearningContextAttention =
  | "focused"
  | "visible"
  | "background"
  | "stale";

export interface LearningContextResourceRef {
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
  collectionId?: string;
  collectionTitle?: string;
  url?: string;
}

export interface RouteLearningContextFocus {
  type: "route";
  pathname: string;
  search?: Record<string, string>;
  routeKind?: string;
  routeName?: string;
}

export interface ContinueItemContext {
  id: string;
  title?: string;
  resourceType?: string;
  progress?: number;
  lastPositionLabel?: string;
}

export interface SourcePreviewContext {
  id: string;
  title?: string;
  type?: string;
  shortDescription?: string;
  itemCount?: number;
  progressLabel?: string;
}

export interface NavLearningContextFocus {
  type: "nav";
  view: "home" | "collection" | "source" | "search" | string;
  activeCollection?: {
    id: string;
    title?: string;
  };
  activeSource?: {
    id: string;
    title?: string;
    type?: string;
  };
  collectionCounts?: {
    total?: number;
    active?: number;
    completed?: number;
    inProgress?: number;
  };
  continueItems: ContinueItemContext[];
  sourcePreviews: SourcePreviewContext[];
  loading?: boolean;
  error?: string;
}

export interface SentenceSnippetContext {
  index: number;
  text: string;
  startOffset?: number;
  endOffset?: number;
}

export interface LookupSelectionContext {
  term: string;
  keyWord?: string;
  sentenceIndex?: number;
  sentenceText?: string;
  sourceId?: string;
  createdAt?: string;
}

export interface ReadingLearningContextFocus {
  type: "reading";
  mode?: "article" | "source" | "review" | string;
  sentenceCount?: number;
  visibleRange?: {
    start: number;
    end: number;
  };
  sentences: SentenceSnippetContext[];
  selectedLookup?: LookupSelectionContext;
  currentSentence?: SentenceSnippetContext;
  recentLookups?: LookupSelectionContext[];
}

export interface PlaybackContext {
  isPlaying: boolean;
  positionSec?: number;
  durationSec?: number;
  playbackRate?: number;
}

export interface TranscriptSegmentSnippetContext {
  index: number;
  startSec?: number;
  endSec?: number;
  text: string;
}

export interface StudyBasketItemContext {
  id: string;
  term?: string;
  sentenceIndex?: number;
  createdAt?: string;
}

export interface MediaLearningContextFocus {
  type: "media";
  sourceType?: "podcast" | "audiobook" | "video" | string;
  playback: PlaybackContext;
  activeSegment?: TranscriptSegmentSnippetContext;
  surroundingSegments: TranscriptSegmentSnippetContext[];
  transcriptVisibleRange?: {
    start: number;
    end: number;
  };
  subtitleOffsetMs?: number;
  intensiveListening?: {
    enabled?: boolean;
    focusedSegmentIndex?: number;
    loopMode?: boolean;
  };
  selectedLookup?: LookupSelectionContext;
  studyBasket?: {
    count: number;
    recentItems: StudyBasketItemContext[];
  };
}

export interface GlobalMediaLearningContextFocus {
  type: "global_media";
  playback: PlaybackContext;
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
    filter?: {
      progress?: string;
      query?: string;
    };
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
  liveCaption?: {
    partialText?: string;
    recentText?: string[];
  };
}

export interface FocusedSentenceLearningContextFocus {
  type: "sentence_study" | "review";
  sentences: SentenceSnippetContext[];
  currentSentence?: SentenceSnippetContext;
  selectedLookup?: LookupSelectionContext;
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

export interface VisualTextRegionLearningContextFocus {
  type: "pdf" | "comic";
  pageIndex?: number;
  region?: {
    text: string;
  };
  selectedLookup?: LookupSelectionContext;
}

export interface GenericLearningContextFocus {
  type: string;
  data?: Record<string, unknown>;
}

export type LearningContextFocus =
  | RouteLearningContextFocus
  | NavLearningContextFocus
  | ReadingLearningContextFocus
  | MediaLearningContextFocus
  | GlobalMediaLearningContextFocus
  | FocusedSentenceLearningContextFocus
  | VisualTextRegionLearningContextFocus
  | GenericLearningContextFocus;

export interface LearningContextSurface {
  id: string;
  platform: LearningContextPlatform;
  kind: LearningContextSurfaceKind;
  title?: string;
  priority: number;
  updatedAt: string;
  resource?: LearningContextResourceRef;
  focus?: LearningContextFocus;
  metadata?: Record<string, unknown>;
}

export interface RegisteredLearningContextSource {
  ownerId: string;
  domain: string;
  surface: LearningContextSurface;
  role: LearningContextRole;
  attention: LearningContextAttention;
  signature?: string;
  updatedAt: string;
}

export type ContextEventTypeV1 = `${string}.${string}.v${number}`;

export interface ContextEventV1 {
  id: string;
  type: ContextEventTypeV1;
  domain: string;
  observedAt: string;
  sourceId: string;
  surfaceId?: string;
  resource?: LearningContextResourceRef;
  payload?: Record<string, unknown>;
}

export type LearningContextEventType = ContextEventTypeV1;
export type LearningContextEvent = ContextEventV1;

export interface LearningContextSnapshot {
  version: 1;
  updatedAt: string;
  route?: RouteLearningContextFocus;
  activeSurface?: LearningContextSurface;
  surfaces: LearningContextSurface[];
  recentEvents: LearningContextEvent[];
}

export interface SerializedSurfaceForAI {
  kind: LearningContextSurfaceKind;
  title?: string;
  resource?: LearningContextResourceRef;
  focus?: LearningContextFocus;
  role?: LearningContextRole;
  attention?: LearningContextAttention;
}

export interface SerializedLearningContextEventForAI {
  type: LearningContextEventType;
  domain: string;
  observedAt: string;
  sourceId: string;
  surfaceId?: string;
  resource?: LearningContextResourceRef;
  payload?: Record<string, unknown>;
}

export interface SerializedDerivedBehaviorSignalForAI {
  type: ContextEventTypeV1;
  domain: string;
  classification: "derived";
  startedAt: string;
  updatedAt: string;
  expiresAt: string;
  resource?: LearningContextResourceRef;
  payload: Record<string, unknown>;
}

export interface LearningContextAIPayload {
  version: 1;
  generatedAt: string;
  route?: RouteLearningContextFocus;
  active?: SerializedSurfaceForAI;
  companions: SerializedSurfaceForAI[];
  recentEvents: SerializedLearningContextEventForAI[];
  derivedSignals: SerializedDerivedBehaviorSignalForAI[];
}

export interface LearningContextLimits {
  recentEvents: number;
  derivedSignals: number;
  dashboardContinueItems: number;
  dashboardSourcePreviews: number;
  readingSentences: number;
  mediaSegments: number;
  textFieldChars: number;
  aiPayloadTextChars: number;
  genericArrayItems: number;
}

export interface LearningContextAIPayloadBudget {
  totalTextChars: number;
  activeSurfaceChars: number;
  companionSurfaceChars: number;
  routeAndNavChars: number;
  recentEventsChars: number;
}

export interface LearningContextDebugStats {
  revision: number;
  sourceCount: number;
  recentEventCount: number;
  lastUpdateReason?: string;
  lastUpdatedOwnerId?: string;
  lastDroppedFieldCount?: number;
  approximateSnapshotJsonSize?: number;
}

export interface LearningContextTransportSnapshot {
  revision: number;
  sources: RegisteredLearningContextSource[];
  recentEvents: ContextEventV1[];
  diagnostics: {
    droppedFieldCount: number;
    approximateJsonSize: number;
    lastUpdateReason?: string;
  };
}

export interface ContextProducerIdentityV1 {
  id: "desktop-renderer" | string;
  instanceId: string;
  platform: "desktop" | "browser" | "os" | string;
  version?: string;
}

export interface ContextProducerFrameBaseV1 {
  protocolVersion: 1;
  producer: ContextProducerIdentityV1;
  seq: number;
  sentAt: string;
  diagnostics?: {
    droppedFieldCount?: number;
    approximateJsonSize?: number;
  };
}

export type ContextProducerFrameV1 = ContextProducerFrameBaseV1 &
  (
    | {
        kind: "snapshot";
        sources: RegisteredLearningContextSource[];
        recentEvents: ContextEventV1[];
      }
    | { kind: "heartbeat" }
    | { kind: "disconnect" }
  );

export interface HubLearningContextSourceV1 extends RegisteredLearningContextSource {
  producerId: string;
  producerInstanceId: string;
  receivedAt: string;
}

export interface HubContextEventV1 extends ContextEventV1 {
  producerId: string;
  producerInstanceId: string;
  receivedAt: string;
}

export interface DerivedBehaviorSignalV1 {
  id: string;
  type: ContextEventTypeV1;
  domain: string;
  classification: "derived";
  startedAt: string;
  updatedAt: string;
  expiresAt: string;
  sourceEventIds: string[];
  resource?: LearningContextResourceRef;
  payload: Record<string, unknown>;
}

export type ContextProducerHealthV1 = "active" | "stale" | "disconnected";

export interface ContextHubProducerStateV1 {
  id: string;
  instanceId: string;
  platform: string;
  version?: string;
  lastSeq: number;
  lastSeenAt: string;
  health: ContextProducerHealthV1;
  sourceCount: number;
  sequenceGapCount: number;
  droppedFrameCount: number;
  sanitizerDroppedFieldCount: number;
}

export interface ContextHubDiagnosticsV1 {
  rejectedFrameCount: number;
  sizeRejectionCount: number;
  producerLimitFrameCount: number;
  duplicateFrameCount: number;
  retiredInstanceFrameCount: number;
  sequenceGapCount: number;
  droppedEventCount: number;
  sanitizerDroppedFieldCount: number;
  lastRejectionReason?: string;
}

export interface ContextCoverageGapV1 {
  active: boolean;
  kind?: "route_only" | "missing_detail_source";
  detectedAt?: string;
  routePathname?: string;
  expectedSourceId?: string;
  message?: string;
}

export interface ContextHubSnapshotV1 {
  version: 1;
  generatedAt: string;
  activeSource?: HubLearningContextSourceV1;
  route?: RouteLearningContextFocus;
  sources: HubLearningContextSourceV1[];
  recentEvents: HubContextEventV1[];
  derivedSignals: DerivedBehaviorSignalV1[];
  producers: ContextHubProducerStateV1[];
  diagnostics: ContextHubDiagnosticsV1;
  coverageGap: ContextCoverageGapV1;
}

export interface NarrationItemV1 {
  id: string;
  kind: "current_context" | "event" | "derived_signal" | "diagnostic";
  text: string;
  priority: number;
  createdAt: string;
  expiresAt: string;
  sourceRefs: string[];
}

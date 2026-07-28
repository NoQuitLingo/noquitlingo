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
  surface: LearningContextSurface;
  role: LearningContextRole;
  attention: LearningContextAttention;
  signature?: string;
  updatedAt: string;
}

export type LearningContextEventType =
  | "reading.lookup.v1"
  | "media.lookup.v1"
  | "media.unclear_mark.v1"
  | "media.bookmark_sentence.v1"
  | string;

export interface LearningContextEvent {
  id: string;
  type: LearningContextEventType;
  createdAt: string;
  surfaceId?: string;
  ownerId?: string;
  resource?: LearningContextResourceRef;
  payload?: Record<string, unknown>;
}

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
  createdAt: string;
  surfaceId?: string;
  resource?: LearningContextResourceRef;
  payload?: Record<string, unknown>;
}

export interface LearningContextAIPayload {
  version: 1;
  generatedAt: string;
  route?: RouteLearningContextFocus;
  active?: SerializedSurfaceForAI;
  companions: SerializedSurfaceForAI[];
  recentEvents: SerializedLearningContextEventForAI[];
}

export interface LearningContextLimits {
  recentEvents: number;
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

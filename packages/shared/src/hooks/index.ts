export * from "./useArticleList";
export * from "./useArticleReader";
export * from "./useReadingTracker";
export * from "./useWordExplainer";
export * from "./useReadingWordWise";
export * from "./useReviewQueue";
export * from "./usePerformanceStats";
export * from "./useStatisticsCalendar";
export * from "./useReviewHubReadModel";
export * from "./usePdfReadModel";
export * from "./useComicReadModel";
export * from "./usePodcast";
export * from "./usePodcastReview";
export * from "./usePodcastClipPlan";
export * from "./useVoicePracticeSession";
export * from "./useSentenceStudy";
export * from "./useSentenceExplainer";
export * from "./useSourceShelfSearch";
export * from "./useClientReadQuery";
export * from "./useClientReadInfiniteQuery";
export * from "./clientReadQueryLifecycle";
export * from "./useClientReadModel";
export * from "./useMediaReadModel";

// New (Phase 1)
export { useWordInteraction } from "./useWordInteraction";
export {
  useVocabularyHighlight,
  HIGHLIGHT_OPTIONS,
} from "./useVocabularyHighlight";

// New (Phase 2)
export {
  useAudioPlayer,
  getAudioPlayerErrorCode,
  PLAYBACK_RATES,
  type AudioPlayerErrorCode,
  type AudioPlayerFailure,
  type AudioSegment,
  type UseAudioPlayerOptions,
  type AudioPlayerState,
  type AudioPlayerActions,
  type UseAudioPlayerReturn,
} from "./useAudioPlayer";

// Collocation Detection (shared across Reading, Audiobook, Podcast)
export {
  useCollocationLoader,
  type Collocation,
  type UseCollocationLoaderOptions,
  type UseCollocationLoaderReturn,
} from "./useCollocationLoader";

export * from "./useArticleList";
export * from "./useArticleReader";
export * from "./useReadingTracker";
export * from "./useWordExplainer";
export * from "./useReviewQueue";
export * from "./usePerformanceStats";
export * from "./usePodcast";
export * from "./usePodcastReview";
export * from "./usePodcastClipPlan";
export * from "./useVoicePracticeSession";
export * from "./useSentenceStudy";
export * from "./useSentenceExplainer";
export * from "./useSourceShelfSearch";

// New (Phase 1)
export { useWordInteraction } from "./useWordInteraction";
export {
  useVocabularyHighlight,
  HIGHLIGHT_OPTIONS,
} from "./useVocabularyHighlight";

// New (Phase 2)
export {
  useAudioPlayer,
  PLAYBACK_RATES,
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

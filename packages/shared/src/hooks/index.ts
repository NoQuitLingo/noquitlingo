export * from "./useArticleList";
export * from "./useReadingTracker";
export * from "./useWordExplainer";
export * from "./useReadingWordWise";
export type * from "./useReviewQueue";
export * from "./usePerformanceStats";
export * from "./useStatisticsCalendar";
export * from "./useReviewHubReadModel";
export * from "./useReviewBrowseReadModel";
export * from "./useReviewBrowseCheckpoint";
export * from "./useReviewChapterSession";
export * from "./useReviewSentenceHelp";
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
export * from "./useSourceLibraryReadModel";
export * from "./useNavigationReadModel";
export * from "./useStablePreviewSources";
export * from "./useCacheAdmission";
export * from "./useSpeechSynthesisProviders";
export * from "./useEmailVerification";
export * from "./useFeedbackCapability";
export * from "./useAuthRetry";
export * from "./useLibraryCatalogReadModels";
export * from "./useContentUploadSelection";
export * from "./useLibraryCollectionsReadModel";
export * from "./useSentenceStudyReadModel";
export * from "./useSentenceStudyCompletion";
export * from "./usePodcastFeedReadModel";
export * from "./usePodcastSubscriptionsReadModel";
export * from "./usePodcastEpisodeReadModel";
export * from "./useLocalDataResource";
export * from "./useLocalSnapshotModel";
export * from "./usePodcastFeedJobs";
export * from "./useClientReadModel";
export * from "./useMediaReadModel";
export * from "./useAudiobookSubtitleUpdates";
export * from "./useAudiobookTranscriptChoices";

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

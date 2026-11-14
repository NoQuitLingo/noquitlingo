// Maintained finite ownership inventory. No directory-wide transport exceptions.
// Registration and test-source presence are never runtime qualification.
const feature = (file, tests, limitation) => ({
  file: `packages/shared/src/localData/features/${file}.ts`,
  tests,
  limitation,
  qualification: "not-run",
});
export const featureInventory = {
  navigation: feature(
    "navigation",
    ["packages/shared/src/hooks/useNavigationReadModel.test.tsx"],
    "Continue depends on retained matching domain cursors.",
  ),
  library: feature(
    "library",
    ["packages/shared/src/localData/features/catalogs.test.ts"],
    "Only committed membership pages are complete; covers require verified bytes.",
  ),
  reading: feature(
    "reading",
    ["packages/shared/src/localData/features/readingPreparation.test.ts"],
    "Prepared chapters and essential images only; bookmarks retain their existing owner.",
  ),
  podcast: feature(
    "podcast",
    ["packages/shared/src/localData/features/catalogs.test.ts"],
    "Saved metadata is not downloaded audio; discovery/provider work remains live.",
  ),
  "podcast-lists": feature(
    "podcastLists",
    ["packages/shared/src/localData/features/podcastLists.test.ts"],
    "List replay is distinct from physical audio downloads.",
  ),
  "audio-content": feature(
    "audio",
    ["packages/shared/src/localData/features/audio.test.ts"],
    "Existing download owners admit audio; metadata alone cannot promise playback.",
  ),
  "visual-reading": feature(
    "visual",
    ["packages/shared/src/hooks/useVisualDocumentReadModel.test.tsx"],
    "Retained raster pages are distinct from PDF.js document bytes and WebView shell delivery.",
  ),
  "saved-results": feature(
    "savedResults",
    [
      "packages/shared/src/utils/dictionaryLookupReader.test.ts",
      "packages/shared/src/localData/features/completedResults.test.ts",
    ],
    "Only eligible completed results; contextual conversations remain modal-local.",
  ),
  vocabulary: feature(
    "vocabulary",
    ["packages/shared/src/localData/features/vocabulary.test.ts"],
    "Wordbooks publish complete revisions; Unicode runtime parity is unqualified.",
  ),
  "content-notes": feature(
    "notes",
    ["packages/shared/src/localData/features/notes.test.ts"],
    "Version conflicts preserve bodies; no new Mobile Notes UI is implied.",
  ),
  "pdf-annotations": feature(
    "annotations",
    [
      "packages/shared/src/localData/features/annotations.test.ts",
      "apps/web/src/views/pdf/usePdfAnnotationState.test.tsx",
    ],
    "Exact revision, required local commit, retained history capacity, native port; cold PDF shell/bytes unqualified.",
  ),
  learning: feature(
    "learning",
    [
      "packages/shared/src/localData/features/learning.test.ts",
      "tests/integration/test_local_learning_postgres.py",
    ],
    "Prepared evidence has explicit versions and bounded queues; scheduling remains server-derived.",
  ),
  "podcast-clips": feature(
    "podcastClips",
    [
      "packages/shared/src/localData/features/podcastClips.test.ts",
      "tests/integration/test_podcast_clip_local_postgres.py",
    ],
    "100 prepared Clips, finite audio budget, complete server selection and native playback require qualification.",
  ),
  "learning-activity": feature(
    "activity",
    ["packages/shared/src/localData/features/statistics.test.ts"],
    "Stable IDs and exact receipts; Android timing needs a rebuilt shell.",
  ),
  statistics: feature(
    "statistics",
    ["packages/shared/src/localData/features/statistics.test.ts"],
    "Known aggregate coverage only; midnight/DST/precision/inclusion must pass golden fixtures.",
  ),
  "voice-practice": feature(
    "voice",
    ["packages/shared/src/localData/features/completedResults.test.ts"],
    "Saved final text does not imply offline cloud conversation or synthesized speech.",
  ),
  preferences: feature(
    "existingOwners",
    ["packages/shared/src/preferences/preferenceJournal.test.ts"],
    "Existing preference journal/settings owner; no duplicate operation queue.",
  ),
  "content-imports": feature(
    "existingOwners",
    ["packages/shared/src/utils/contentUploadQueue.test.ts"],
    "Owned originals/upload queue; restart can require file reselection; processing remains backend-owned.",
  ),
  "account-capabilities": feature(
    "existingOwners",
    ["packages/api/src/auth.test.ts"],
    "Native verified local binding is not network, billing, admin or provider authority.",
  ),
};

export const consumerRoots = [
  "packages/shared/src/hooks/useNavigationReadModel.ts",
  "packages/shared/src/hooks/useSourceLibraryReadModel.ts",
  "packages/shared/src/hooks/usePodcastFeedReadModel.ts",
  "packages/shared/src/hooks/usePodcastReview.ts",
  "packages/shared/src/hooks/useReviewBrowseReadModel.ts",
  "packages/shared/src/hooks/useReviewChapterSession.ts",
  "packages/shared/src/hooks/usePodcastEpisodeReview.ts",
  "packages/shared/src/hooks/usePerformanceStats.ts",
  "packages/shared/src/hooks/usePodcastLists.ts",
  "packages/shared/src/hooks/useLocalLearningRecords.ts",
  "packages/shared/src/hooks/useLocalDataResource.ts",
  "packages/shared/src/hooks/useReadingContentReadModel.ts",
  "packages/shared/src/hooks/useCachedArticleReader.ts",
  "packages/shared/src/hooks/useSentenceStudyReadModel.ts",
  "packages/shared/src/utils/loadReadingContent.ts",
  "packages/shared/src/utils/loadSentenceStudyContent.ts",
  "apps/mobile/src/features/reading/ReadingCacheBoundary.tsx",
  "apps/mobile/src/features/reading/SentenceStudyCacheBoundary.tsx",
  "apps/web/src/views/pdf/usePdfAnnotations.ts",
  "apps/web/src/views/pdf/usePdfAnnotationState.ts",
  "apps/web/src/views/pdf/PdfAnnotationNotice.tsx",
  "apps/web/src/views/podcast/PodcastClipReviewView.tsx",
  "apps/mobile/src/features/review/screens/PodcastClipReviewScreen.tsx",
];
// New files in the owned feature namespace and annotation UI namespace are
// automatically checked, even before another file imports them.
export const automaticScopes = [
  "packages/shared/src/localData/features/",
  "apps/web/src/views/pdf/usePdfAnnotation",
  "apps/web/src/views/pdf/PdfAnnotation",
];

export const transportSymbols = new Set([
  "apiGet",
  "apiPost",
  "apiPut",
  "apiPatch",
  "apiDelete",
  "authFetch",
  "getAccessToken",
  "getRefreshToken",
  "createSqliteLocalDataStorage",
  "createIndexedDbLocalDataStorage",
  "createSqliteCacheStorage",
  "MMKV",
  "AsyncStorage",
]);
// Exact existing synchronization owners, not permissions for consumers/helpers.
export const transportOwners = {
  // Legacy live Clip playback only; the installed local port never uses it.
  "apps/mobile/src/features/review/screens/PodcastClipReviewScreen.tsx": [
    "authService.getAccessToken",
  ],
  "packages/shared/src/localData/features/statistics.ts": [
    "apiGet",
    "apiPost",
    "apiPut",
  ],
  "packages/shared/src/localData/features/learning.ts": ["apiGet", "apiPost"],
  "packages/shared/src/localData/features/reviewWorkspace.ts": ["authFetch"],
  "packages/shared/src/localData/features/vocabulary.ts": [
    "apiGet",
    "apiPost",
    "apiPut",
  ],
  "packages/shared/src/localData/features/podcastLists.ts": [
    "apiGet",
    "apiPost",
  ],
  "packages/shared/src/localData/features/podcastClips.ts": [
    "apiGet",
    "apiPost",
  ],
  "packages/shared/src/localData/features/podcastEpisodes.ts": ["apiPost"],
  "packages/shared/src/localData/features/podcastActivity.ts": ["apiPost"],
};

// Finite stop points for helper-graph traversal. These modules are separately
// reviewed owners, not legacy screen exceptions. A new helper is never exempt.
const seam = (owner, reason) => ({ owner, reason });
export const delegatedSeams = {
  "packages/shared/src/localData/runtime.ts": seam(
    "LocalDataRuntime",
    "The admitted transactional store/preparation coordinator; no renderer SQL.",
  ),
  "packages/shared/src/platform/adapter.ts": seam(
    "platform adapter",
    "Injected platform capability contract, not an implementation or fallback.",
  ),
  "packages/shared/src/clientCache/clientReadCache.ts": seam(
    "ClientReadCache",
    "Existing retained/disposable content reader; generation and no-store checks remain owned here.",
  ),
  "packages/shared/src/clientCache/media/mediaReadCache.ts": seam(
    "media owner",
    "Verified bytes and finite leases are not screen storage.",
  ),
  "packages/shared/src/utils/readingProgressOutbox.ts": seam(
    "Reading progress",
    "Existing conditional outbox; do not migrate to a second journal.",
  ),
  "packages/shared/src/utils/readingBookmarkStore.ts": seam(
    "Reading bookmark",
    "Existing required bookmark/CAS business records.",
  ),
  "packages/shared/src/utils/readingBookmarkController.ts": seam(
    "Reading bookmark",
    "Admitted cursor lifecycle and entry reconciliation.",
  ),
  "packages/shared/src/utils/pageProgress.ts": seam(
    "page progress",
    "Existing native/IndexedDB progress writer; independent from annotations.",
  ),
  "packages/shared/src/utils/actionFailureFeedback.ts": seam(
    "feedback",
    "Existing feedback/analytics boundary, not domain persistence.",
  ),
  "apps/web/src/context/PodcastContext.tsx": seam(
    "Web playback owner",
    "Existing global player owns playback/downloads; Review uses its pause action before starting a clip.",
  ),
  "apps/web/src/utils/backendEndpoint.ts": seam(
    "Web backend selection",
    "Existing account/Desktop endpoint resolver; consumers receive URLs without direct settings storage access.",
  ),
  "apps/web/src/lib/webImageResource.ts": seam(
    "Web image transport",
    "Existing admission/digest-verified image acquisition; cover consumers do not fetch or persist bytes.",
  ),
  "apps/web/src/lib/webClientCache.ts": seam(
    "Web composition",
    "Selects browser/Electron/native adapters; no new UI persistence capability.",
  ),
  "apps/mobile/src/lib/mobileClientCache.ts": seam(
    "Mobile composition",
    "Selects native drivers/private roots; absent native storage is not browser fallback.",
  ),
  "apps/mobile/src/lib/mobileChapterDelivery.ts": seam(
    "chapter transport",
    "Existing authenticated/digest-verified native transport.",
  ),
  "apps/web/src/api/contentAnnotations.ts": seam(
    "PDF annotation port",
    "Selects native or admitted business-store port; no HTTP mutation fallback.",
  ),
  "apps/web/src/utils/mediaUrl.ts": seam(
    "media URL owner",
    "Central resource URL resolution; never arbitrary screen URLs.",
  ),
  "apps/web/src/utils/actionFailureReporting.ts": seam(
    "feedback",
    "Existing sanitized feedback reporting; not a cache owner.",
  ),
  "apps/mobile/src/utils/mobileActionFailure.ts": seam(
    "feedback",
    "Existing sanitized feedback reporting; not a cache owner.",
  ),
  "apps/mobile/src/theme/mobileThemeContext.tsx": seam(
    "theme",
    "Existing theme/settings owner, independent of domain records.",
  ),
};

export const legacyExceptions = [
  {
    file: "apps/mobile/src/features/review/screens/PodcastClipReviewScreen.tsx",
    owner: "Clip playback",
    reason:
      "Exact getAccessToken use remains only in the pre-local-port live audio fallback; normal retained playback uses local.audio and never reads credentials.",
    removal:
      "Remove the legacy live source fallback when all supported shells install the Clip port; every other raw consumer transport stays forbidden.",
  },
  {
    file: "apps/web/src/components/reading/ReadingMode.tsx",
    owner: "Reading workspace",
    reason:
      "Mixed workspace still composes live OCR/AI and lookup orchestration alongside local readers.",
    removal:
      "Extract unrelated live workspace transports before making the entire route a strict consumer root; loadReadingContent and its helper graph are guarded now.",
  },
  {
    file: "apps/web/src/components/sentence-study/SentenceStudy.tsx",
    owner: "Sentence Study workspace",
    reason: "Mixed workspace still owns live simplification/TTS orchestration.",
    removal:
      "Extract live orchestration before strict whole-route coverage; loadSentenceStudyContent and its helper graph are guarded now.",
  },
  {
    file: "apps/mobile/app/reading/[id].tsx",
    owner: "native Reading workspace",
    reason:
      "Native rendering, live support actions and local read/evidence paths share this route.",
    removal:
      "Separate support-action transports before strict whole-route coverage; cache boundary and shared read model are guarded now.",
  },
  {
    file: "apps/web/src/views/pdf/MobilePdfReaderView.tsx",
    owner: "embedded PDF renderer",
    reason:
      "PDF.js bytes, live OCR/TTS and host/local annotations are separate capabilities in the same view.",
    removal:
      "Extract live document/support transports; annotation hooks and facade are already guarded by ownership seams.",
  },
  {
    file: "apps/web/src/views/pdf/PdfReaderView.tsx",
    owner: "Web/Desktop PDF renderer",
    reason:
      "Retained raster and PDF.js byte acquisition are not interchangeable offline capabilities.",
    removal:
      "Extract document acquisition/support transports before strict whole-route coverage; annotations are guarded now.",
  },
];

import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MessageDescriptor } from "@lumoralingo/i18n";
import { ToastProvider } from "../ui";
import ReadingMode, { sortReadingArticleListItems } from "./ReadingMode";
import { getWebReadingProgressStorage } from "../../utils/webReadingProgressStorage";
import {
  notifyContentProgressChanged,
  createReadingProgressBinding,
  readReadingProgressOutbox,
  writeReadingProgressOutbox,
  readReadingBookmark,
  readingBookmarkIdentity,
} from "@lumoralingo/shared";
import { authService, contentProgressApi } from "@lumoralingo/api";
import {
  ClientReadCache,
  CLIENT_CACHE_LIMITS,
  createCacheScope,
  createMemoryCacheStorage,
  readingCoreResource,
} from "@lumoralingo/shared/client-cache";
import type ReadingTracker from "../../utils/ReadingTracker";

const cacheFixture = vi.hoisted(() => ({
  cache: null as unknown as ClientReadCache,
  useRealReading: false,
  trackers: [] as ReadingTracker[],
}));
vi.mock("../../lib/webClientCache", () => ({
  getWebClientCache: () => cacheFixture.cache,
}));

function createDeferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
}

const readingBundle = (
  index: number,
  title: string,
  resumeSentenceIndex?: number,
) => ({
  id: `epub:book-one:${index}`,
  title,
  source_type: "epub" as const,
  sentence_count: 2,
  blocks: [
    {
      type: "paragraph" as const,
      white_space: "normal" as const,
      sentences: ["First.", "Final."],
    },
  ],
  sentences: [],
  metadata: {
    source_item_id: "book-one",
    toc: [
      { id: "chapter-1", title: "Chapter One", source_id: "epub:book-one:0" },
      { id: "chapter-2", title: "Chapter Two", source_id: "epub:book-one:1" },
      { id: "chapter-3", title: "Chapter Three", source_id: "epub:book-one:2" },
    ],
    ...(resumeSentenceIndex === undefined
      ? {}
      : {
          resume_anchor: {
            kind: "sentence" as const,
            index: resumeSentenceIndex,
          },
        }),
  },
  study_highlights: [],
  unclear_sentences: [],
});

interface ReadingTrackerMockInstance {
  sourceId: string;
  getCurrentSourceId: () => string;
  start: ReturnType<typeof vi.fn>;
  end: ReturnType<typeof vi.fn>;
  setAnchor: ReturnType<typeof vi.fn>;
  setProgressSuppressed: ReturnType<typeof vi.fn>;
}

interface MockReaderViewProps {
  article: {
    id: string;
    title: string;
    metadata?: { toc?: unknown[]; resume_anchor?: unknown };
    studyWordSet?: Set<string>;
    studyPhraseSet?: Set<string>;
    highlightSet?: Set<string>;
    knownWords?: Set<string>;
  };
  onBackToLibrary: () => void;
  onNavigateToSource?: (sourceId: string) => void;
  onWordClick: (word: string, sentence: string, keyWord?: string) => void;
  trackerRef?: React.RefObject<{
    sourceId: string;
    setAnchor: (anchor: unknown) => void;
  } | null>;
  customWordbookBanner?: MessageDescriptor | null;
  onDismissCustomWordbookBanner?: () => void;
  reviewWorkspaceHeader?: React.ReactNode;
  tocProgressBySourceId?: Record<
    string,
    { status?: string | null; progressPercent?: number | null }
  >;
  onTocOpen?: () => void;
  onInitialPositionReady?: (articleId: string) => void;
  resumeSentenceIndexOverride?: number | null;
  onPageSectionsExpiryChange?: (expiresAt: number | null) => void;
  emphasizedStudyWordSet?: Set<string>;
  emphasizedStudyPhraseSet?: Set<string>;
  interactiveLookupScope?: "all" | "highlighted";
  onVisibleSentenceRangeChange?: (
    range: { start: number; end: number } | null,
  ) => void;
}

const readingApiMocks = vi.hoisted(() => ({
  getEpubCatalog: vi.fn(),
  getEpubUnitsWithStatus: vi.fn(),
  getReadingBundle: vi.fn(),
  markReadingUnitCompleted: vi.fn(),
}));

const readingTrackerMocks = vi.hoisted(() => ({
  construct: vi.fn(),
  start: vi.fn(),
  end: vi.fn(),
  setAnchor: vi.fn(),
  instances: [] as ReadingTrackerMockInstance[],
}));

const sharedMocks = vi.hoisted(() => ({
  useWordExplainer: vi.fn(),
  handleWordClick: vi.fn(),
}));
const reviewActivityMocks = vi.hoisted(() => ({
  options: [] as Array<Record<string, unknown>>,
  recordInteraction: vi.fn(),
  flush: vi.fn(async () => undefined),
  stop: vi.fn(async () => undefined),
}));

const globalStateMocks = vi.hoisted(() => ({
  activeWordbookWords: [] as string[],
  autoPronounce: false,
}));
const lookupAudioMocks = vi.hoisted(() => ({
  play: vi.fn(async () => undefined),
  stop: vi.fn(async () => undefined),
}));
vi.mock("../../utils/ttsAudio", () => ({
  TtsPlaybackSession: class {
    play = lookupAudioMocks.play;
    stop = lookupAudioMocks.stop;
  },
}));
const readerViewMocks = vi.hoisted(() => ({
  deferInitialPositionReady: false,
  completeInitialPosition: null as (() => void) | null,
  publishVisibleRange: null as
    ((range: { start: number; end: number } | null) => void) | null,
  resumeSentenceIndexOverrides: [] as Array<number | null | undefined>,
}));
const highlightStateMocks = vi.hoisted(() => ({
  studyWordSet: new Set<string>(),
  studyPhraseSet: new Set<string>(),
  wordbookWordSet: new Set<string>(),
  wordbookPhraseSet: new Set<string>(),
  masteredWordSet: new Set<string>(),
  masteredPhraseSet: new Set<string>(),
}));

const apiPostMock = vi.hoisted(() => vi.fn());
const apiPutMock = vi.hoisted(() => vi.fn());

const apiAuthMocks = vi.hoisted(() => ({
  authFetch: vi.fn(),
  apiGet: vi.fn(),
  apiPost: apiPostMock,
  apiPut: apiPutMock,
}));

const apiClientMocks = vi.hoisted(() => ({
  apiPost: apiPostMock,
  apiPut: apiPutMock,
  deleteVocabularyLookup: vi.fn(),
  getUnfamiliarItems: vi.fn(),
  getVocabularyLookupLogs: vi.fn(),
  invalidateUnfamiliarItemsCache: vi.fn(),
  setLexicalMastery: vi.fn(),
}));

vi.mock("./ReaderView", async () => {
  const React = await vi.importActual<typeof import("react")>("react");
  const { useI18n } = await vi.importActual<
    typeof import("@lumoralingo/i18n/react")
  >("@lumoralingo/i18n/react");
  return {
    default: function MockReaderView(props: MockReaderViewProps) {
      const { formatMessage } = useI18n();
      const { article, onInitialPositionReady, trackerRef } = props;
      const lastOverride = readerViewMocks.resumeSentenceIndexOverrides.at(-1);
      if (
        readerViewMocks.resumeSentenceIndexOverrides.length === 0 ||
        lastOverride !== props.resumeSentenceIndexOverride
      ) {
        readerViewMocks.resumeSentenceIndexOverrides.push(
          props.resumeSentenceIndexOverride,
        );
      }
      React.useEffect(() => {
        readerViewMocks.publishVisibleRange =
          props.onVisibleSentenceRangeChange || null;
        return () => {
          readerViewMocks.publishVisibleRange = null;
        };
      }, [props.onVisibleSentenceRangeChange]);

      React.useEffect(() => {
        trackerRef?.current?.setAnchor({ kind: "sentence", index: 0 });
      }, [article.id, trackerRef]);

      React.useLayoutEffect(() => {
        const completeInitialPosition = () =>
          onInitialPositionReady?.(article.id);
        if (readerViewMocks.deferInitialPositionReady) {
          readerViewMocks.completeInitialPosition = completeInitialPosition;
          return () => {
            if (
              readerViewMocks.completeInitialPosition ===
              completeInitialPosition
            ) {
              readerViewMocks.completeInitialPosition = null;
            }
          };
        }
        completeInitialPosition();
      }, [article.id, onInitialPositionReady]);

      return (
        <div
          data-testid="reader-view"
          data-interactive-lookup-scope={props.interactiveLookupScope}
        >
          <div>{props.reviewWorkspaceHeader}</div>
          {props.customWordbookBanner ? (
            <div>
              <span>{formatMessage(props.customWordbookBanner)}</span>
              <button
                type="button"
                onClick={props.onDismissCustomWordbookBanner}
              >
                Dismiss custom wordbook banner
              </button>
            </div>
          ) : null}
          <h1>{article.title}</h1>
          <div data-testid="study-words">
            {Array.from(article.studyWordSet || [])
              .sort()
              .join(", ")}
          </div>
          <div data-testid="study-phrases">
            {Array.from(article.studyPhraseSet || [])
              .sort()
              .join(", ")}
          </div>
          <div data-testid="emphasized-study-words">
            {Array.from(props.emphasizedStudyWordSet || [])
              .sort()
              .join(", ")}
          </div>
          <div data-testid="emphasized-study-phrases">
            {Array.from(props.emphasizedStudyPhraseSet || [])
              .sort()
              .join(", ")}
          </div>
          <div data-testid="wordbook-highlights">
            {Array.from(article.highlightSet || [])
              .sort()
              .join(", ")}
          </div>
          <div data-testid="known-words">
            {Array.from(article.knownWords || [])
              .sort()
              .join(", ")}
          </div>
          <div data-testid="toc-progress-props">
            {JSON.stringify(props.tocProgressBySourceId || {})}
          </div>
          <div data-testid="toc-props">
            {JSON.stringify(article.metadata?.toc || [])}
          </div>
          <div data-testid="resume-anchor">
            {JSON.stringify(article.metadata?.resume_anchor)}
          </div>
          <button type="button" onClick={props.onTocOpen}>
            Open TOC
          </button>
          <button
            type="button"
            onClick={() => props.onPageSectionsExpiryChange?.(Date.now())}
          >
            Expire staged pages
          </button>
          <div data-testid="reader-tracker-state">
            {trackerRef?.current?.sourceId || "missing"}
          </div>
          <button
            type="button"
            onClick={() => props.onNavigateToSource?.("epub:book-one:0")}
          >
            Navigate chapter one
          </button>
          <button
            type="button"
            onClick={() => props.onNavigateToSource?.("epub:book-one:1")}
          >
            Navigate chapter two
          </button>
          <button
            type="button"
            onClick={() => props.onNavigateToSource?.("epub:book-one:2")}
          >
            Navigate chapter three
          </button>
          <button
            type="button"
            onClick={() =>
              trackerRef?.current?.setAnchor({ kind: "sentence", index: 0 })
            }
          >
            Publish visible anchor
          </button>
          <button type="button" onClick={props.onBackToLibrary}>
            Back
          </button>
          <button
            type="button"
            onClick={() =>
              props.onWordClick("opaque", "The rule was opaque.", "opaque")
            }
          >
            Mark opaque
          </button>
        </div>
      );
    },
  };
});

vi.mock("../../utils/ReadingTracker", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../utils/ReadingTracker")>();
  return {
    default: vi.fn().mockImplementation(function (
      ...args: ConstructorParameters<typeof actual.default>
    ) {
      const [article, api] = args;
      readingTrackerMocks.construct(article, api);
      if (cacheFixture.useRealReading) {
        const tracker = new actual.default(...args);
        cacheFixture.trackers.push(tracker);
        return tracker;
      }
      const sourceId = String((article as { id?: unknown })?.id || "");
      const instance: ReadingTrackerMockInstance = {
        sourceId,
        getCurrentSourceId: () => sourceId,
        start: vi.fn(() => readingTrackerMocks.start(sourceId)),
        end: vi.fn(() => readingTrackerMocks.end(sourceId)),
        setAnchor: vi.fn((anchor: unknown) =>
          readingTrackerMocks.setAnchor(sourceId, anchor),
        ),
        setProgressSuppressed: vi.fn(),
      };
      readingTrackerMocks.instances.push(instance);
      return instance;
    }),
  };
});

vi.mock("./ReadingVirtualizedRenderer", () => ({
  default: ({ title }: { title: string }) => <div>{title}</div>,
}));

vi.mock("./WordInspector", () => ({
  default: (props: {
    onMarkAsKnown: (word: string) => void | Promise<void>;
    onUserActivity?: () => void;
    showVocabularyActions?: boolean;
    selectedWord?: string | null;
    isWordKnown?: boolean;
  }) => (
    <div>
      <span data-testid="word-inspector-mastery">
        {props.isWordKnown ? "known" : "learning"}
      </span>
      <span data-testid="word-inspector-vocabulary-actions">
        {props.showVocabularyActions === false ? "hidden" : "shown"}
      </span>
      <button
        type="button"
        onClick={() => void props.onMarkAsKnown(props.selectedWord || "opaque")}
      >
        Mark selected known
      </button>
      <button type="button" onClick={props.onUserActivity}>
        Inspector activity
      </button>
    </div>
  ),
}));

vi.mock("../../utils/readingContentAdapter", () => ({
  getReadingCatalog: readingApiMocks.getEpubCatalog,
  getReadingUnitsWithStatus: readingApiMocks.getEpubUnitsWithStatus,
  getReadingBundle: readingApiMocks.getReadingBundle,
  markReadingUnitCompleted: readingApiMocks.markReadingUnitCompleted,
}));

vi.mock("../../api/reading", () => readingApiMocks);

vi.mock("../../api/auth", async (original) => ({
  ...(await original<typeof import("../../api/auth")>()),
  ...apiAuthMocks,
}));

// Domain adapter seam for workspace-only UI scenarios. These numeric session
// fixtures are not durable-owner integration; the cache/bookmark group uses the
// real content and progress owners, and learning receipts have SQL owner tests.
vi.mock("../../utils/readingReviewAdapter", async (original) => ({
  ...(await original<typeof import("../../utils/readingReviewAdapter")>()),
  getReadingReviewQueue: (limit = 20) =>
    apiAuthMocks.apiGet(`/api/reading-review/queue?limit=${limit}`),
  startReadingReviewSession: (itemId: number | string) =>
    apiAuthMocks.apiPost(`/api/reading-review/items/${itemId}/sessions`, {}),
  recordReadingReviewSignal: (
    sessionId: number | string,
    unitSourceId: string,
    signal: {
      sentence_index: number;
      sentence_text: string;
      normalized_query: string;
      metadata?: unknown;
    },
  ) =>
    apiAuthMocks.apiPost(`/api/reading-review/sessions/${sessionId}/signals`, {
      unit_source_id: unitSourceId,
      sentence_index: signal.sentence_index,
      sentence_text: signal.sentence_text,
      query: signal.normalized_query,
      metadata: signal.metadata,
    }),
  saveReadingReviewProgress: (
    sessionId: number | string,
    index: number | null,
  ) =>
    apiAuthMocks.apiPut(`/api/reading-review/sessions/${sessionId}/progress`, {
      progress: { sentence_index: index },
    }),
  completeReadingReviewSession: (sessionId: number | string) =>
    apiAuthMocks.apiPost(
      `/api/reading-review/sessions/${sessionId}/complete`,
      {},
    ),
}));

vi.mock("../../api/client", () => apiClientMocks);

vi.mock("../../context/GlobalContext", () => ({
  useGlobalState: () => ({
    state: {
      settings: {
        activeWordbookWords: globalStateMocks.activeWordbookWords,
        autoPronounce: globalStateMocks.autoPronounce,
        collocationDisplayLevel: "core",
        markerModePrefetchExplanation: false,
        readingWordWiseEnabled: false,
      },
    },
    actions: { updateSetting: vi.fn() },
  }),
}));

vi.mock("../../context/PodcastContext", () => ({
  usePodcast: () => ({ currentEpisode: null }),
}));

vi.mock("@lumoralingo/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lumoralingo/shared")>();
  return {
    ...actual,
    // The cache lifecycle group below uses the real adapter and tracker; older
    // workspace tests keep their bundle fixture to isolate review behavior.
    loadReadingContent: async (
      options: Parameters<typeof actual.loadReadingContent>[0],
    ) => {
      if (cacheFixture.useRealReading)
        return actual.loadReadingContent(options);
      const { sourceId } = options;
      const data = await readingApiMocks.getReadingBundle(
        sourceId,
        { includeSentences: false },
        null,
      );
      return {
        article: data,
        core: data,
        updatedAt: Date.now(),
      };
    },
    useCollocationLoader: () => ({
      getCollocations: vi.fn(() => []),
      loadCollocations: vi.fn(),
      prefetchCollocations: vi.fn(),
    }),
  };
});

vi.mock("../../hooks/useWordExplainer", () => ({
  useWordExplainer: sharedMocks.useWordExplainer,
}));

vi.mock("../../hooks/useHighlightState", () => ({
  useHighlightState: () => highlightStateMocks,
}));

vi.mock("../../hooks/useReviewActivityTracker", () => ({
  useReviewActivityTracker: (options: Record<string, unknown>) => {
    reviewActivityMocks.options.push(options);
    return {
      recordInteraction: reviewActivityMocks.recordInteraction,
      flush: reviewActivityMocks.flush,
      stop: reviewActivityMocks.stop,
    };
  },
}));

const getArticleReviewSidebar = () => {
  const sidebar = screen.getByRole("complementary", {
    name: "Article review session",
  });
  expect(sidebar).not.toBeNull();
  return sidebar as HTMLElement;
};

describe("ReadingMode behavior", () => {
  afterEach(() => {
    cleanup();
    cacheFixture.cache.dispose();
    authService.setSessionScope(null);
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    cacheFixture.useRealReading = false;
    cacheFixture.trackers = [];
    apiAuthMocks.authFetch.mockReset();
    cacheFixture.cache = new ClientReadCache(createMemoryCacheStorage());
    const scope = createCacheScope("https://reader.test", "account-a");
    cacheFixture.cache.setScope(scope);
    authService.setSessionScope(scope);
    globalStateMocks.activeWordbookWords = [];
    globalStateMocks.autoPronounce = false;
    lookupAudioMocks.play.mockClear();
    lookupAudioMocks.stop.mockClear();
    readerViewMocks.deferInitialPositionReady = false;
    readerViewMocks.completeInitialPosition = null;
    readerViewMocks.publishVisibleRange = null;
    readerViewMocks.resumeSentenceIndexOverrides = [];
    highlightStateMocks.studyWordSet = new Set();
    highlightStateMocks.studyPhraseSet = new Set();
    highlightStateMocks.wordbookWordSet = new Set();
    highlightStateMocks.wordbookPhraseSet = new Set();
    highlightStateMocks.masteredWordSet = new Set();
    highlightStateMocks.masteredPhraseSet = new Set();
    HTMLElement.prototype.scrollTo = vi.fn();
    window.scrollTo = vi.fn();
    class MockIntersectionObserver {
      observe = vi.fn();
      disconnect = vi.fn();
      unobserve = vi.fn();
    }
    globalThis.IntersectionObserver =
      MockIntersectionObserver as unknown as typeof IntersectionObserver;
    readingApiMocks.getEpubCatalog.mockReset();
    readingApiMocks.getEpubUnitsWithStatus.mockReset();
    readingApiMocks.getReadingBundle.mockReset();
    readingApiMocks.markReadingUnitCompleted.mockReset();
    readingTrackerMocks.construct.mockReset();
    readingTrackerMocks.start.mockReset();
    readingTrackerMocks.end.mockReset();
    readingTrackerMocks.setAnchor.mockReset();
    readingTrackerMocks.instances.length = 0;
    readingTrackerMocks.start.mockResolvedValue(undefined);
    readingTrackerMocks.end.mockResolvedValue(undefined);
    sharedMocks.useWordExplainer.mockReset();
    sharedMocks.handleWordClick.mockReset();
    reviewActivityMocks.options.length = 0;
    reviewActivityMocks.recordInteraction.mockReset();
    reviewActivityMocks.flush.mockClear();
    reviewActivityMocks.stop.mockClear();
    apiAuthMocks.apiGet.mockReset();
    apiAuthMocks.apiPost.mockReset();
    apiAuthMocks.apiPut.mockReset();
    apiClientMocks.deleteVocabularyLookup.mockReset();
    apiClientMocks.getUnfamiliarItems.mockReset();
    apiClientMocks.getVocabularyLookupLogs.mockReset();
    apiClientMocks.invalidateUnfamiliarItemsCache.mockReset();
    apiClientMocks.setLexicalMastery.mockReset();
    apiClientMocks.setLexicalMastery.mockResolvedValue({
      canonical_text: "opaque",
      item_type: "word",
      mastered: true,
    });
    window.localStorage.clear();
    readingApiMocks.getEpubUnitsWithStatus.mockResolvedValue({ units: [] });
    readingApiMocks.markReadingUnitCompleted.mockResolvedValue({
      source_type: "epub",
      source_id: "epub:book-one:0",
      anchor: { kind: "sentence", index: 11 },
      is_completed: false,
    });
    readingApiMocks.getReadingBundle.mockResolvedValue({
      id: "epub:book-one:0",
      title: "Chapter One",
      source_type: "epub",
      blocks: [],
      sentences: [],
      metadata: {},
      study_highlights: [],
      unclear_sentences: [],
    });
    apiAuthMocks.apiGet.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/review/queue")) {
        return { count: 0, items: [] };
      }
      if (url.startsWith("/api/reading-review/queue")) {
        return { due_count: 0, total_count: 0, items: [] };
      }
      if (url.startsWith("/api/content-review/podcast/queue")) {
        return { due_count: 0, total_count: 0, items: [] };
      }
      return {};
    });
    apiAuthMocks.apiPost.mockImplementation(async (url, payload) => {
      const requestUrl = String(url);
      if (requestUrl.endsWith("/items/12/sessions")) {
        return {
          session_id: 42,
          item: {
            id: 12,
            unit_source_id: "epub:book-one:0",
            source_type: "epub",
            title: "Chapter One",
            due_at: "2026-08-10T00:00:00Z",
            enrolled_at: "2026-08-09T00:00:00Z",
            metadata: {},
          },
          resumed: false,
          progress: null,
          signals: [],
          review_targets: [
            {
              query_type: "word",
              normalized_query: "opaque",
              sentence_index: 0,
              sentence_text: "The rule was opaque.",
            },
          ],
          highlight_sentence_indexes: [0],
        };
      }
      if (requestUrl.endsWith("/sessions/42/signals")) {
        const signal = payload as {
          unit_source_id: string;
          sentence_index: number;
          sentence_text: string;
          query: string;
          metadata?: Record<string, unknown>;
        };
        return {
          signal_key: `reading-evidence-v1:${JSON.stringify([
            signal.unit_source_id,
            signal.sentence_index,
            signal.query.includes(" ") ? "phrase" : "word",
            signal.query,
          ])}`,
          query_type: signal.query.includes(" ") ? "phrase" : "word",
          normalized_query: signal.query,
          sentence_index: signal.sentence_index,
          sentence_text: signal.sentence_text,
          observed_at: "2026-08-10T01:00:00Z",
          metadata: signal.metadata || {},
        };
      }
      if (requestUrl.endsWith("/sessions/42/complete")) {
        return {
          item_id: 12,
          session_id: 42,
          transition_id: 99,
          signal_count: 1,
          rating: "Hard",
          answered_at: "2026-08-10T02:00:00Z",
          next_due_at: "2026-08-11T02:00:00Z",
        };
      }
      return {};
    });
    apiAuthMocks.apiPut.mockResolvedValue({});
    apiClientMocks.getUnfamiliarItems.mockResolvedValue({ items: [] });
    apiClientMocks.getVocabularyLookupLogs.mockResolvedValue([]);
    sharedMocks.useWordExplainer.mockReturnValue({
      selectedWord: null,
      isPhrase: false,
      inspectorData: null,
      isInspecting: false,
      contextExplanation: null,
      isExplaining: false,
      explainStyle: "default",
      currentSentenceContext: "",
      handleWordClick: sharedMocks.handleWordClick,
      openLookup: sharedMocks.handleWordClick,
      contextualLookupSession: null,
      conversation: undefined,
      closeInspector: vi.fn(),
      changeExplainStyle: vi.fn(),
      generatedImage: null,
      isGeneratingImage: false,
      imagePrompt: null,
      generateImage: vi.fn(),
      prefetchContextExplanation: vi.fn(),
    });
  });

  it.each([false, true])(
    "respects the automatic cloud lookup audio fence (allowed: %s)",
    async (allowed) => {
      globalStateMocks.autoPronounce = true;
      sharedMocks.useWordExplainer.mockReturnValue({
        ...sharedMocks.useWordExplainer.getMockImplementation()?.(),
        automaticLookupAudioAllowed: allowed,
      });
      readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });
      readingApiMocks.getReadingBundle.mockResolvedValue({
        id: "epub:book-one:0",
        title: "Chapter One",
        source_type: "epub",
        blocks: [],
        sentences: ["The rule was opaque."],
        metadata: {},
        study_highlights: [],
        unclear_sentences: [],
      });
      render(
        <ToastProvider>
          <MemoryRouter
            initialEntries={["/reading?source_id=epub%3Abook-one%3A0"]}
          >
            <ReadingMode />
          </MemoryRouter>
        </ToastProvider>,
      );
      const user = userEvent.setup();
      await user.click(
        await screen.findByRole("button", { name: /mark opaque/i }),
      );
      expect(sharedMocks.handleWordClick).toHaveBeenCalled();
      expect(lookupAudioMocks.play).toHaveBeenCalledTimes(allowed ? 1 : 0);
    },
  );

  describe("real cache and progress lifecycle", () => {
    const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
    const id = "epub:book-one:0";
    const revision = "a".repeat(64);
    const nextRevision = "b".repeat(64);
    let serverIndex = 1;
    let documentRevision = revision;
    const core = (version = revision, canonicalId = id) => ({
      ...readingBundle(0, "Saved chapter"),
      requested_source_id: id,
      id: canonicalId,
      core_revision: version,
      full_text: "First. Final.",
      metadata: {
        ...readingBundle(0, "Saved chapter").metadata,
        artifact_key: version,
      },
    });
    const live = (index = 1, version = revision, canonicalId = id) => ({
      requested_source_id: id,
      id: canonicalId,
      source_type: "epub",
      core_revision: version,
      study_highlights: ["opaque"],
      unclear_sentences: [],
      metadata: { resume_anchor: { kind: "sentence", index } },
      reader_bootstrap: {
        schema_version: 1,
        navigation: { previous: null, next: null },
        lookup: { count: 0, capped: false },
        revisions: { core: version, study: "content:1" },
      },
    });
    const seed = () =>
      cacheFixture.cache.read(
        readingCoreResource(apiAuthMocks.authFetch, {
          sourceId: id,
          locale: "en-US",
          includeSentences: false,
        }),
      );
    const open = (review = false, strict = false) => {
      const view = (
        <ToastProvider>
          <MemoryRouter
            initialEntries={[
              `/reading?source_id=${encodeURIComponent(id)}${review ? "&review_item_id=12&review_mode=content_review" : ""}`,
            ]}
          >
            <ReadingMode />
          </MemoryRouter>
        </ToastProvider>
      );
      return render(strict ? <StrictMode>{view}</StrictMode> : view);
    };
    const ready = () => screen.findByTestId("reader-tracker-state");
    const currentBinding = () =>
      createReadingProgressBinding(cacheFixture.cache.getScope()!, () => true);
    const bookmark = (binding = currentBinding(), sourceId = id) =>
      readReadingBookmark({
        storage: getWebReadingProgressStorage(),
        binding,
        identity: readingBookmarkIdentity(core(documentRevision, sourceId)),
        signal: new AbortController().signal,
      });
    const request = (sourceId = id, index = 1) => ({
      source_type: "epub",
      source_id: sourceId,
      anchor: { kind: "sentence" as const, index },
    });

    beforeEach(() => {
      serverIndex = 1;
      documentRevision = revision;
      // jsdom has no Web Locks. Cross-tab exclusion itself is covered by the
      // real-browser storage gate; this fixture supplies one runtime's lock.
      Object.defineProperty(navigator, "locks", {
        configurable: true,
        value: {
          request: async (
            _name: string,
            options: { signal?: AbortSignal },
            work: () => Promise<unknown>,
          ) => {
            options.signal?.throwIfAborted();
            return work();
          },
        },
      });
      cacheFixture.useRealReading = true;
      readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });
      apiAuthMocks.authFetch.mockImplementation(async (path: string) =>
        Response.json(
          path.includes("/reading/core?") ? core() : live(serverIndex),
        ),
      );
      vi.spyOn(contentProgressApi, "resolveReadingProgress").mockImplementation(
        async (value) => ({
          ...value,
          requested_source_id: value.source_id,
          total: 2,
          document_revision: documentRevision,
          content_version: documentRevision,
          progress_version: "c".repeat(64),
          progress: {
            source_type: "epub",
            source_id: value.source_id,
            anchor: { kind: "sentence", index: serverIndex },
            is_completed: false,
          },
        }),
      );
      vi.spyOn(contentProgressApi, "replayReadingProgress").mockImplementation(
        async (value) => {
          serverIndex = value.anchor.index;
          return {
            source_type: "epub",
            source_id: value.source_id,
            anchor: value.anchor,
            updated_at: null,
          };
        },
      );
    });
    afterEach(() => {
      vi.mocked(contentProgressApi.resolveReadingProgress).mockRestore();
      vi.mocked(contentProgressApi.replayReadingProgress).mockRestore();
      if (originalLocks)
        Object.defineProperty(navigator, "locks", originalLocks);
      else Reflect.deleteProperty(navigator, "locks");
    });

    it("waits for required entry state without a temporary reader or layout-zero writes", async () => {
      await seed();
      const held = createDeferred<void>();
      const resolve = vi
        .mocked(contentProgressApi.resolveReadingProgress)
        .getMockImplementation()!;
      vi.mocked(contentProgressApi.resolveReadingProgress).mockImplementation(
        async (...args) => {
          const result = await resolve(...args);
          await held.promise;
          return result;
        },
      );
      open();
      await screen.findByRole("status", { name: "Opening reading chapter" });
      expect(
        screen.queryByTestId("reading-cached-preview"),
      ).not.toBeInTheDocument();
      expect(cacheFixture.trackers).toHaveLength(0);
      expect(apiAuthMocks.apiPut).not.toHaveBeenCalled();
      await act(async () => held.resolve());
      await ready();
      expect(screen.getByTestId("resume-anchor")).toHaveTextContent(
        '"index":1',
      );
      expect(cacheFixture.trackers).toHaveLength(1);
      await cacheFixture.trackers[0].flushProgress();
      expect(apiAuthMocks.apiPut).not.toHaveBeenCalled();
    });

    it("bootstraps the real cache read after StrictMode lifetime replay", async () => {
      await seed();
      open(false, true);
      await ready();
      expect(screen.getByTestId("resume-anchor")).toHaveTextContent(
        '"index":1',
      );
    });

    it("uses the wordbook that finished while required bookmark reconciliation was held", async () => {
      await seed();
      const held = createDeferred<void>();
      const resolve = vi
        .mocked(contentProgressApi.resolveReadingProgress)
        .getMockImplementation()!;
      vi.mocked(contentProgressApi.resolveReadingProgress).mockImplementation(
        async (...args) => {
          const result = await resolve(...args);
          await held.promise;
          return result;
        },
      );
      const view = open();
      await screen.findByRole("status", { name: "Opening reading chapter" });
      highlightStateMocks.wordbookWordSet = new Set(["first"]);
      view.rerender(
        <ToastProvider>
          <MemoryRouter
            initialEntries={[`/reading?source_id=${encodeURIComponent(id)}`]}
          >
            <ReadingMode />
          </MemoryRouter>
        </ToastProvider>,
      );
      await act(async () => held.resolve());
      await ready();
      expect(screen.getByTestId("wordbook-highlights")).toHaveTextContent(
        "first",
      );
    });

    it("keeps an admitted reader past cache age while background reads remain held", async () => {
      let offset =
        -CLIENT_CACHE_LIMITS.domains["reading-core"].displayMs + 1_000;
      cacheFixture.cache.dispose();
      cacheFixture.cache = new ClientReadCache(createMemoryCacheStorage(), {
        now: () => Date.now() + offset,
      });
      cacheFixture.cache.setScope(authService.getSessionScope());
      await seed();
      open();
      await ready();
      offset = 0;
      const tracker = cacheFixture.trackers[0];
      apiAuthMocks.authFetch.mockImplementation(() => new Promise(() => {}));
      await act(async () => {
        await cacheFixture.cache.refresh(["reading-core"]);
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 1_100));
      });
      expect(screen.getByTestId("reader-tracker-state")).toBeInTheDocument();
      expect(
        screen.queryByTestId("reading-cached-preview"),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId("resume-anchor")).toHaveTextContent(
        '"index":1',
      );
      expect(cacheFixture.trackers).toEqual([tracker]);
    });

    it("saves the exiting account's dirty cursor without writing through the next account", async () => {
      open();
      await ready();
      const oldBinding = currentBinding(),
        old = cacheFixture.trackers[0];
      old.setProgressSuppressed(false);
      // A real backwards intent differs from the acknowledged entry bookmark.
      old.onSentenceView(0);
      const held = createDeferred<Response>();
      apiAuthMocks.authFetch.mockReturnValue(held.promise);
      const nextScope = createCacheScope("https://reader.test", "account-b");
      await act(async () => {
        authService.setSessionScope(nextScope);
        cacheFixture.cache.setScope(nextScope);
      });
      expect(
        screen.queryByTestId("reader-tracker-state"),
      ).not.toBeInTheDocument();
      expect((await bookmark(oldBinding))?.value.anchor?.index).toBe(0);
      expect((await bookmark(oldBinding))?.value.pending).toBe(true);
      expect(await bookmark()).toBeNull();
      old.onSentenceView(9);
      await old.flushProgress();
      expect(apiAuthMocks.apiPut).not.toHaveBeenCalled();
      expect(contentProgressApi.replayReadingProgress).not.toHaveBeenCalled();
      expect((await bookmark(oldBinding))?.value.anchor?.index).toBe(0);
    });

    it("offers required local entry-state recovery without publishing a temporary reader", async () => {
      await seed();
      const failedRead = vi
        .spyOn(getWebReadingProgressStorage(), "getItem")
        .mockImplementation(() => {
          throw new Error("required bookmark storage unavailable");
        });
      open();
      await screen.findByRole("button", { name: /try again/i });
      expect(screen.getByRole("alert")).toBeInTheDocument();
      expect(
        screen.queryByTestId("reading-cached-preview"),
      ).not.toBeInTheDocument();
      expect(cacheFixture.trackers).toHaveLength(0);
      failedRead.mockRestore();
      await userEvent.click(screen.getByRole("button", { name: /try again/i }));
      await ready();
      expect(cacheFixture.trackers).toHaveLength(1);
    });

    it("updates same-version live decorations without restarting the tracker or changing its restore seed", async () => {
      open();
      await ready();
      const tracker = cacheFixture.trackers[0];
      tracker.setProgressSuppressed(false);
      tracker.onSentenceView(0);
      apiAuthMocks.authFetch.mockImplementation(async (path: string) =>
        Response.json(
          path.includes("/reading/core?")
            ? core()
            : { ...live(0), study_highlights: ["updated"] },
        ),
      );
      await act(async () =>
        cacheFixture.cache.invalidateScope(cacheFixture.cache.getScope()!, [
          "reading-core",
        ]),
      );
      await waitFor(() =>
        expect(screen.getByTestId("study-words")).toHaveTextContent("updated"),
      );
      expect(cacheFixture.trackers).toHaveLength(1);
      expect(screen.getByTestId("resume-anchor")).toHaveTextContent(
        '"index":1',
      );
      await tracker.flushProgress();
      await waitFor(() =>
        expect(contentProgressApi.replayReadingProgress).toHaveBeenCalledWith(
          expect.objectContaining({
            anchor: { kind: "sentence", index: 0 },
            document_revision: revision,
          }),
          expect.anything(),
        ),
      );
    });

    it.each(["matched", "mismatched", "unavailable"])(
      "admits the frozen bookmark before held %s learning decorations settle",
      async (outcome) => {
        const state = createDeferred<Response>();
        apiAuthMocks.authFetch.mockImplementation(async (path: string) =>
          path.includes("/reading/core?")
            ? Response.json(core())
            : state.promise,
        );
        open();
        await ready();
        const tracker = cacheFixture.trackers[0];
        expect(screen.getByTestId("resume-anchor")).toHaveTextContent(
          '"index":1',
        );
        expect(
          screen.queryByTestId("reading-cached-preview"),
        ).not.toBeInTheDocument();
        await act(async () =>
          state.resolve(
            outcome === "unavailable"
              ? new Response(null, { status: 503 })
              : Response.json({
                  ...live(
                    0,
                    outcome === "mismatched" ? nextRevision : revision,
                  ),
                  study_highlights: ["late-decoration"],
                }),
          ),
        );
        if (outcome === "matched") {
          await waitFor(() =>
            expect(screen.getByTestId("study-words")).toHaveTextContent(
              "late-decoration",
            ),
          );
        } else {
          expect(screen.getByTestId("study-words")).not.toHaveTextContent(
            "late-decoration",
          );
        }
        expect(screen.getByTestId("resume-anchor")).toHaveTextContent(
          '"index":1',
        );
        expect(cacheFixture.trackers).toEqual([tracker]);
        expect(contentProgressApi.replayReadingProgress).not.toHaveBeenCalled();
      },
    );

    it("discards an old decoration denial after synchronous account A-B-A admission", async () => {
      const oldState = createDeferred<Response>();
      let stateCalls = 0;
      apiAuthMocks.authFetch.mockImplementation(async (path: string) => {
        if (path.includes("/reading/core?")) return Response.json(core());
        return ++stateCalls === 1
          ? oldState.promise
          : Response.json({ ...live(), study_highlights: ["current-account"] });
      });
      open();
      await ready();
      const firstTracker = cacheFixture.trackers[0];
      const originalScope = cacheFixture.cache.getScope()!;
      await act(async () => {
        const otherScope = createCacheScope("https://reader.test", "account-b");
        authService.setSessionScope(otherScope);
        cacheFixture.cache.setScope(otherScope);
        authService.setSessionScope(originalScope);
        cacheFixture.cache.setScope(originalScope);
      });
      await waitFor(() => expect(cacheFixture.trackers).toHaveLength(2));
      await waitFor(() =>
        expect(screen.getByTestId("study-words")).toHaveTextContent(
          "current-account",
        ),
      );
      await act(async () =>
        oldState.resolve(new Response(null, { status: 403 })),
      );
      expect(screen.getByTestId("reader-tracker-state")).toBeInTheDocument();
      expect(screen.getByTestId("study-words")).toHaveTextContent(
        "current-account",
      );
      expect(cacheFixture.trackers[1]).not.toBe(firstTracker);
      expect(screen.getByTestId("resume-anchor")).toHaveTextContent(
        '"index":1',
      );
    });

    it("retains committed decorations while a same-version live refresh is unavailable", async () => {
      open();
      await ready();
      await waitFor(() =>
        expect(screen.getByTestId("study-words")).toHaveTextContent("opaque"),
      );
      const tracker = cacheFixture.trackers[0];
      const state = createDeferred<Response>();
      apiAuthMocks.authFetch.mockImplementation(async (path: string) =>
        path.includes("/reading/core?") ? Response.json(core()) : state.promise,
      );
      await act(async () =>
        cacheFixture.cache.invalidateScope(cacheFixture.cache.getScope()!, [
          "reading-core",
        ]),
      );
      await waitFor(() =>
        expect(
          apiAuthMocks.authFetch.mock.calls.filter(([path]) =>
            String(path).includes("/reading/state?"),
          ).length,
        ).toBe(2),
      );
      expect(screen.getByTestId("study-words")).toHaveTextContent("opaque");
      await act(async () => state.resolve(new Response(null, { status: 503 })));
      expect(screen.getByTestId("study-words")).toHaveTextContent("opaque");
      expect(screen.getByTestId("resume-anchor")).toHaveTextContent(
        '"index":1',
      );
      expect(cacheFixture.trackers).toEqual([tracker]);
    });

    it("reconciles a retiring writer's ambiguous cursor before installing a changed revision", async () => {
      open();
      await ready();
      const old = cacheFixture.trackers[0];
      old.setProgressSuppressed(false);
      old.onSentenceView(1);
      apiAuthMocks.apiPut.mockRejectedValue({ status: 503 });
      serverIndex = 0;
      documentRevision = nextRevision;
      apiAuthMocks.authFetch.mockImplementation(async (path: string) =>
        Response.json(
          path.includes("/reading/core?")
            ? core(nextRevision)
            : live(serverIndex, nextRevision),
        ),
      );
      await act(async () =>
        cacheFixture.cache.invalidateScope(cacheFixture.cache.getScope()!, [
          "reading-core",
        ]),
      );
      await waitFor(() => expect(cacheFixture.trackers).toHaveLength(2));
      await ready();
      expect(screen.getByTestId("resume-anchor")).toHaveTextContent(
        '"index":0',
      );
      expect(
        screen.queryByTestId("reading-progress-conflict"),
      ).not.toBeInTheDocument();
      expect(
        (
          await readReadingProgressOutbox(
            getWebReadingProgressStorage(),
            currentBinding(),
            "epub",
            id,
          )
        )?.request.anchor.index,
      ).toBeUndefined();
      expect(contentProgressApi.replayReadingProgress).not.toHaveBeenCalled();
    });

    it.each(["invalidation", "foreground"])(
      "refreshes the tracker's actual continuous-reading unit after %s",
      async (reason) => {
        open();
        await ready();
        const tracker = cacheFixture.trackers[0];
        const nextId = "epub:book-one:1";
        tracker.setProgressSuppressed(false);
        tracker.setContentSource(nextId);
        tracker.onSentenceView(1);
        apiAuthMocks.apiPut.mockRejectedValue({ status: 503 });
        serverIndex = 0;
        apiAuthMocks.authFetch.mockClear();
        apiAuthMocks.authFetch.mockImplementation(async (path: string) => {
          const url = new URL(path, "https://reader.test");
          const sourceId = url.searchParams.get("source_id");
          expect(sourceId).toBe(nextId);
          return Response.json({
            ...(path.includes("/reading/core?")
              ? core(revision, nextId)
              : live(serverIndex, revision, nextId)),
            requested_source_id: nextId,
          });
        });
        if (reason === "invalidation") {
          await act(async () =>
            cacheFixture.cache.invalidateScope(cacheFixture.cache.getScope()!, [
              "reading-core",
            ]),
          );
        } else {
          await act(async () => {
            window.dispatchEvent(new Event("online"));
          });
        }
        await waitFor(() => expect(cacheFixture.trackers).toHaveLength(2));
        await ready();
        expect(cacheFixture.trackers[1].getCurrentSourceId()).toBe(nextId);
        expect(screen.getByTestId("resume-anchor")).toHaveTextContent(
          '"index":0',
        );
        expect(
          apiAuthMocks.authFetch.mock.calls.every(
            ([path]) =>
              new URL(path, "https://reader.test").searchParams.get(
                "source_id",
              ) === nextId,
          ),
        ).toBe(true);
        expect(contentProgressApi.replayReadingProgress).not.toHaveBeenCalled();
      },
    );

    const useNavigationResponses = () => {
      apiAuthMocks.authFetch.mockImplementation(async (path: string) => {
        const sourceId = new URL(path, "https://reader.test").searchParams.get(
          "source_id",
        )!;
        return Response.json(
          {
            ...(path.includes("/reading/core?")
              ? core(revision, sourceId)
              : live(serverIndex, revision, sourceId)),
            requested_source_id: sourceId,
          },
          {
            headers: path.includes("/reading/core?")
              ? {
                  "Cache-Control": "private, max-age=0",
                  ETag: `"${revision}"`,
                  "X-Lumora-Local-Retention": "v1",
                  "X-Lumora-Content-Key": `chapter-core/${encodeURIComponent(sourceId)}/core`,
                  "X-Lumora-Content-Revision": revision,
                }
              : { "Cache-Control": "private, no-store" },
          },
        );
      });
    };
    const coreRequests = () =>
      apiAuthMocks.authFetch.mock.calls
        .map(([path]) => new URL(path, "https://reader.test"))
        .filter((url) => url.pathname === "/api/content/reading/core")
        .map((url) => ({
          source: url.searchParams.get("source_id"),
          previous: url.searchParams.get("navigation_from_source_id"),
          revision: url.searchParams.get("navigation_from_revision"),
        }));

    it("annotates only consecutive foreground chapter demands, never entry, back, jump or refresh", async () => {
      const user = userEvent.setup();
      let now = Date.now();
      cacheFixture.cache.dispose();
      cacheFixture.cache = new ClientReadCache(createMemoryCacheStorage(), {
        now: () => now,
      });
      cacheFixture.cache.setScope(authService.getSessionScope());
      useNavigationResponses();
      open();
      await ready();
      expect(coreRequests()).toEqual([
        { source: id, previous: null, revision: null },
      ]);
      // The initial request also restored a non-zero resume cursor.
      expect(screen.getByTestId("resume-anchor")).toHaveTextContent(
        '"index":1',
      );
      for (const [label, sourceId] of [
        ["two", "epub:book-one:1"],
        ["three", "epub:book-one:2"],
        ["one", id],
        ["three", "epub:book-one:2"],
      ]) {
        // Retained rows revalidate at an actual foreground freshness boundary.
        now += CLIENT_CACHE_LIMITS.domains["reading-core"].freshMs + 1;
        await user.click(
          screen.getByRole("button", { name: `Navigate chapter ${label}` }),
        );
        await waitFor(() =>
          expect(screen.getByTestId("reader-tracker-state")).toHaveTextContent(
            sourceId,
          ),
        );
      }
      expect(coreRequests()).toEqual([
        { source: id, previous: null, revision: null },
        { source: "epub:book-one:1", previous: id, revision },
        { source: "epub:book-one:2", previous: "epub:book-one:1", revision },
        { source: id, previous: null, revision: null },
        { source: "epub:book-one:2", previous: null, revision: null },
      ]);
      now += CLIENT_CACHE_LIMITS.domains["reading-core"].freshMs + 1;
      await act(async () => window.dispatchEvent(new Event("online")));
      await waitFor(() => expect(coreRequests()).toHaveLength(6));
      expect(coreRequests().at(-1)).toEqual({
        source: "epub:book-one:2",
        previous: null,
        revision: null,
      });
    });

    it.each(["blur", "offline", "visibility"])(
      "irreversibly retires a queued navigation hint on %s without canceling the demand",
      async (event) => {
        const user = userEvent.setup();
        useNavigationResponses();
        open();
        await ready();
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        const originalRead = cacheFixture.cache.read.bind(cacheFixture.cache);
        const held = vi
          .spyOn(cacheFixture.cache, "read")
          .mockImplementation(async (resource, options) => {
            if (resource.id === "epub:book-one:1") {
              entered.resolve();
              await release.promise;
            }
            return originalRead(resource, options);
          });
        const hidden = Object.getOwnPropertyDescriptor(document, "hidden");
        try {
          await user.click(
            screen.getByRole("button", { name: "Navigate chapter two" }),
          );
          await entered.promise;
          await act(async () => {
            if (event === "visibility") {
              Object.defineProperty(document, "hidden", {
                configurable: true,
                value: true,
              });
              document.dispatchEvent(new Event("visibilitychange"));
              // Becoming visible again cannot resurrect an earlier intent.
              Object.defineProperty(document, "hidden", {
                configurable: true,
                value: false,
              });
            } else window.dispatchEvent(new Event(event));
            release.resolve();
          });
          await waitFor(() =>
            expect(
              screen.getByTestId("reader-tracker-state"),
            ).toHaveTextContent("epub:book-one:1"),
          );
          expect(coreRequests().at(-1)).toEqual({
            source: "epub:book-one:1",
            previous: null,
            revision: null,
          });
        } finally {
          release.resolve();
          held.mockRestore();
          if (hidden) Object.defineProperty(document, "hidden", hidden);
          else Reflect.deleteProperty(document, "hidden");
        }
      },
    );

    it("does not create a forward hint for a review navigation", async () => {
      const user = userEvent.setup();
      useNavigationResponses();
      open(true);
      // The review sidebar can mount before the chapter has finished opening.
      // Wait for the reader's actual navigation action, not only that shell.
      await user.click(
        await screen.findByRole("button", { name: "Navigate chapter two" }),
      );
      await waitFor(() => expect(coreRequests()).toHaveLength(2));
      expect(
        coreRequests().every(
          (request) => request.previous === null && request.revision === null,
        ),
      ).toBe(true);
    });

    it("automatically resolves aliases to the server without transplanting coordinates", async () => {
      const canonical = "epub:book-new:0";
      await writeReadingProgressOutbox(
        window.localStorage,
        currentBinding(),
        request(id, 8),
      );
      await writeReadingProgressOutbox(
        window.localStorage,
        currentBinding(),
        request(canonical, 1),
      );
      apiAuthMocks.apiPut.mockRejectedValue({ status: 503 });
      serverIndex = 0;
      vi.mocked(contentProgressApi.resolveReadingProgress).mockImplementation(
        async (value) => ({
          ...value,
          requested_source_id: value.source_id,
          source_id: canonical,
          anchor: {
            kind: "sentence",
            index: value.source_id === id ? 0 : value.anchor.index,
          },
          total: 2,
          document_revision: documentRevision,
          content_version: documentRevision,
          progress_version: "c".repeat(64),
          progress: {
            source_type: "epub",
            source_id: canonical,
            anchor: { kind: "sentence", index: serverIndex },
            is_completed: false,
          },
        }),
      );
      apiAuthMocks.authFetch.mockImplementation(async (path: string) =>
        Response.json(
          path.includes("/reading/core?")
            ? core(revision, canonical)
            : live(serverIndex, revision, canonical),
        ),
      );
      open();
      await ready();
      expect(screen.getByTestId("resume-anchor")).toHaveTextContent(
        '"index":0',
      );
      expect(
        screen.queryByTestId("reading-progress-conflict"),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId("reader-tracker-state")).toHaveTextContent(
        canonical,
      );
      expect(
        (
          await readReadingProgressOutbox(
            getWebReadingProgressStorage(),
            currentBinding(),
            "epub",
            id,
          )
        )?.request.anchor.index,
      ).toBeUndefined();
      expect(contentProgressApi.resolveReadingProgress).toHaveBeenCalledWith(
        expect.objectContaining({
          source_id: id,
          anchor: { kind: "sentence", index: 8 },
        }),
        expect.anything(),
      );
      expect(contentProgressApi.replayReadingProgress).not.toHaveBeenCalled();
    });

    it("prepares review without an interim reader or session, then retains the session on same-version refresh", async () => {
      await seed();
      const held = createDeferred<Response>();
      apiAuthMocks.authFetch.mockReturnValue(held.promise);
      open(true);
      await screen.findByRole("status", { name: "Opening reading chapter" });
      expect(
        apiAuthMocks.apiPost.mock.calls.some(([path]) =>
          String(path).endsWith("/sessions"),
        ),
      ).toBe(false);
      await act(async () => held.resolve(Response.json(live())));
      await screen.findByLabelText("Article review session");
      await waitFor(() =>
        expect(
          apiAuthMocks.apiPost.mock.calls.filter(([path]) =>
            String(path).endsWith("/sessions"),
          ),
        ).toHaveLength(1),
      );
      apiAuthMocks.authFetch.mockImplementation(async (path: string) =>
        Response.json(path.includes("/reading/core?") ? core() : live()),
      );
      await act(async () =>
        cacheFixture.cache.invalidateScope(cacheFixture.cache.getScope()!, [
          "reading-core",
        ]),
      );
      await waitFor(() =>
        expect(apiAuthMocks.authFetch).toHaveBeenCalledTimes(4),
      );
      expect(
        apiAuthMocks.apiPost.mock.calls.filter(([path]) =>
          String(path).endsWith("/sessions"),
        ),
      ).toHaveLength(1);
      expect(cacheFixture.trackers).toHaveLength(0);
    });

    it.each([401, 403])(
      "retires the visible reader after a progress write returns %s and retains its pending cursor",
      async (status) => {
        open();
        await ready();
        const tracker = cacheFixture.trackers[0];
        tracker.setProgressSuppressed(false);
        tracker.onSentenceView(0);
        vi.mocked(contentProgressApi.replayReadingProgress).mockRejectedValue({
          status,
        });
        await act(async () => tracker.flushProgress());
        await waitFor(() =>
          expect(
            screen.queryByTestId("reader-tracker-state"),
          ).not.toBeInTheDocument(),
        );
        expect(
          screen.queryByTestId("reading-cached-preview"),
        ).not.toBeInTheDocument();
        expect(
          (
            await readReadingProgressOutbox(
              getWebReadingProgressStorage(),
              currentBinding(),
              "epub",
              id,
            )
          )?.request.anchor.index,
        ).toBe(0);
        tracker.onSentenceView(9);
        await tracker.flushProgress();
        expect(
          (
            await readReadingProgressOutbox(
              getWebReadingProgressStorage(),
              currentBinding(),
              "epub",
              id,
            )
          )?.request.anchor.index,
        ).toBe(0);
      },
    );
  });

  it("keeps reading units in chapter order instead of moving in-progress units first", () => {
    const sorted = sortReadingArticleListItems([
      {
        source_id: "epub:book-one:2",
        index: 2,
        title: "Chapter Three",
        status: "in_progress",
        content_progress: {
          current_index: 4,
          total: 20,
          updated_at: "2026-07-03T12:00:00Z",
        },
      },
      {
        source_id: "epub:book-one:0",
        index: 0,
        title: "Chapter One",
        status: "completed",
        content_progress: {
          current_index: 20,
          total: 20,
          updated_at: "2026-07-01T12:00:00Z",
        },
      },
      {
        source_id: "epub:book-one:1",
        index: 1,
        title: "Chapter Two",
        status: "not_started",
      },
    ]);

    expect(sorted.map((item) => item.source_id)).toEqual([
      "epub:book-one:0",
      "epub:book-one:1",
      "epub:book-one:2",
    ]);
  });

  it("opens a direct resume target before hydrating the chapter library", async () => {
    readerViewMocks.deferInitialPositionReady = true;
    const user = userEvent.setup();
    const staleBundle = createDeferred<ReturnType<typeof readingBundle>>();
    const activeBundle = createDeferred<ReturnType<typeof readingBundle>>();
    const catalog = createDeferred<{
      items: Array<{
        id: string;
        filename: string;
        title: string;
        size_bytes: number;
      }>;
    }>();
    readingApiMocks.getReadingBundle
      .mockReturnValueOnce(staleBundle.promise)
      .mockReturnValue(activeBundle.promise);
    readingApiMocks.getEpubCatalog.mockReturnValue(catalog.promise);

    render(
      <StrictMode>
        <ToastProvider>
          <MemoryRouter
            initialEntries={["/reading?source_id=epub%3Abook-one%3A0"]}
          >
            <ReadingMode />
          </MemoryRouter>
        </ToastProvider>
      </StrictMode>,
    );

    await waitFor(() => {
      expect(readingApiMocks.getReadingBundle).toHaveBeenCalledTimes(2);
      expect(readingApiMocks.getReadingBundle).toHaveBeenLastCalledWith(
        "epub:book-one:0",
        { includeSentences: false },
        null,
      );
    });

    await act(async () => {
      staleBundle.resolve(readingBundle(0, "Stale Chapter"));
    });

    expect(screen.queryByText("Reading Mode")).not.toBeInTheDocument();
    expect(screen.queryByText("Loading Library...")).not.toBeInTheDocument();
    const openingStatus = screen.getByRole("status");
    expect(openingStatus).toHaveTextContent("Opening reading chapter");
    expect(openingStatus.querySelector('[class*="animate-"]')).toBeNull();
    expect(openingStatus.querySelector("svg")).toBeNull();
    expect(readingApiMocks.getEpubCatalog).not.toHaveBeenCalled();

    await act(async () => {
      activeBundle.resolve(readingBundle(0, "Chapter One", 1));
    });

    await waitFor(() => {
      expect(readerViewMocks.completeInitialPosition).not.toBeNull();
    });
    expect(
      screen.getByText("Chapter One", { selector: "h1" }),
    ).not.toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Opening reading chapter",
    );
    await waitFor(() => {
      expect(readingApiMocks.getEpubCatalog).toHaveBeenCalledTimes(1);
    });

    await act(async () => {
      readerViewMocks.completeInitialPosition?.();
    });

    expect(
      await screen.findByRole("heading", { name: "Chapter One" }),
    ).toBeVisible();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    await act(async () => {
      catalog.resolve({
        items: [
          {
            id: "book-one",
            filename: "book-one.epub",
            title: "Book One",
            size_bytes: 1024,
          },
        ],
      });
    });
    expect(readingApiMocks.getEpubUnitsWithStatus).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(
      await screen.findByPlaceholderText("Filter articles…"),
    ).toBeVisible();
    expect(screen.queryByText("Reading Mode")).not.toBeInTheDocument();
    await waitFor(() => {
      expect(readingApiMocks.getEpubUnitsWithStatus).toHaveBeenCalled();
    });
  });

  it("starts Article Review activity only after a valid domain session", async () => {
    const user = userEvent.setup();
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={[
            "/reading?source_id=epub%3Abook-one%3A0&review_item_id=12&review_mode=content_review",
          ]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    expect(reviewActivityMocks.options.at(-1)).toEqual({
      item: null,
      enabled: true,
    });
    await screen.findByText(/Review session #42 is active/i);
    await waitFor(() => {
      expect(reviewActivityMocks.options.at(-1)).toEqual({
        item: {
          reviewKind: "article",
          reviewItemId: "12",
          reviewMode: "due",
          sourceType: "epub",
          sourceId: "epub:book-one:0",
          reviewSessionId: "42",
        },
        enabled: true,
      });
    });
    expect(readingTrackerMocks.construct).not.toHaveBeenCalled();

    await user.click(
      screen.getByRole("button", { name: "Inspector activity" }),
    );
    expect(reviewActivityMocks.recordInteraction).toHaveBeenCalledOnce();
  });

  it("disables global lookup logging in content review mode", async () => {
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={[
            "/reading?source_id=epub%3Abook-one%3A0&review_item_id=12&review_mode=content_review",
          ]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    await waitFor(() => {
      expect(sharedMocks.useWordExplainer).toHaveBeenCalledWith(
        expect.objectContaining({ logLookups: false }),
      );
    });
  });

  it("keeps global lookup logging enabled in normal reading mode", async () => {
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });

    render(
      <ToastProvider>
        <MemoryRouter initialEntries={["/reading?book_id=book-one"]}>
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    await waitFor(() => {
      expect(sharedMocks.useWordExplainer).toHaveBeenCalledWith(
        expect.objectContaining({ logLookups: true }),
      );
    });
  });

  it("never turns an ordinary Reading lookup into Sentence Review", async () => {
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={["/reading?source_id=epub%3Abook-one%3A0"]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    await screen.findByText("Chapter One");
    expect(screen.getByTestId("reader-view")).toHaveAttribute(
      "data-interactive-lookup-scope",
      "all",
    );
    expect(
      screen.getByTestId("reader-view").closest(".review-study-highlights"),
    ).toBeNull();
    const latestExplainerOptions = sharedMocks.useWordExplainer.mock.calls
      .at(-1)
      ?.at(0) as
      | {
          onLookupLogged?: (payload: {
            id?: number;
            lookupWord: string;
            selectedText: string;
            contextSentence: string;
            sourceType: string;
            sourceId?: string | null;
            sentenceIndex?: number;
          }) => void;
        }
      | undefined;

    act(() => {
      latestExplainerOptions?.onLookupLogged?.({
        id: 123,
        lookupWord: "opaque",
        selectedText: "opaque",
        contextSentence: "The rule was opaque.",
        sourceType: "epub",
        sourceId: "epub:book-one:0",
        sentenceIndex: 0,
      });
    });

    expect(apiPostMock).not.toHaveBeenCalledWith(
      "/api/review/create",
      expect.anything(),
    );
  });

  it("keeps imported Shared Wordbook words highlighted in normal reading", async () => {
    highlightStateMocks.wordbookWordSet = new Set(["opaque"]);
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });
    readingApiMocks.getReadingBundle.mockResolvedValue({
      id: "epub:book-one:0",
      title: "Chapter One",
      source_type: "epub",
      blocks: [{ type: "paragraph", sentences: ["The rule was opaque."] }],
      sentences: [],
      metadata: {},
      study_highlights: [],
      unclear_sentences: [],
    });

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={["/reading?source_id=epub%3Abook-one%3A0"]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    expect(await screen.findByTestId("wordbook-highlights")).toHaveTextContent(
      "opaque",
    );
  });

  it("invalidates unfamiliar items when shared lookup logging succeeds in normal reading mode", async () => {
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });

    render(
      <ToastProvider>
        <MemoryRouter initialEntries={["/reading?book_id=book-one"]}>
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    await waitFor(() => {
      expect(sharedMocks.useWordExplainer).toHaveBeenCalledWith(
        expect.objectContaining({ logLookups: true }),
      );
    });

    const latestExplainerOptions = sharedMocks.useWordExplainer.mock.calls
      .at(-1)
      ?.at(0) as
      | {
          onLookupLogged?: (payload: {
            id?: number;
            lookupWord: string;
            selectedText: string;
            contextSentence: string;
            sourceType: string;
            sourceId?: string | null;
          }) => void;
        }
      | undefined;

    act(() => {
      latestExplainerOptions?.onLookupLogged?.({
        id: 123,
        lookupWord: "x",
        selectedText: "x",
        contextSentence: "",
        sourceType: "epub",
        sourceId: null,
      });
    });

    expect(apiClientMocks.invalidateUnfamiliarItemsCache).toHaveBeenCalledTimes(
      1,
    );
  });

  it("writes explicit mastery after marking a word as known", async () => {
    const user = userEvent.setup();
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={["/reading?source_id=epub%3Abook-one%3A0"]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    await screen.findByText("Chapter One");
    await user.click(
      screen.getByRole("button", { name: /mark selected known/i }),
    );

    await waitFor(() => {
      expect(apiClientMocks.setLexicalMastery).toHaveBeenCalledWith({
        text: "opaque",
        mastered: true,
      });
    });
  });

  it.each(["opaque", "takes off"])(
    "uses retained mastery for the inspector and reverse action (%s)",
    async (term) => {
      const user = userEvent.setup();
      const field = term.includes(" ")
        ? "masteredPhraseSet"
        : "masteredWordSet";
      highlightStateMocks[field] = new Set([term]);
      sharedMocks.useWordExplainer.mockReturnValue({
        ...sharedMocks.useWordExplainer.getMockImplementation()?.(),
        selectedWord: term,
      });
      readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });
      apiClientMocks.setLexicalMastery.mockImplementation(async (input) => {
        highlightStateMocks[field] = new Set();
        return { canonical_text: input.text, mastered: input.mastered };
      });
      render(
        <ToastProvider>
          <MemoryRouter
            initialEntries={["/reading?source_id=epub%3Abook-one%3A0"]}
          >
            <ReadingMode />
          </MemoryRouter>
        </ToastProvider>,
      );

      await screen.findByText("Chapter One");
      expect(screen.getByTestId("known-words")).toHaveTextContent(term);
      expect(screen.getByTestId("word-inspector-mastery")).toHaveTextContent(
        "known",
      );
      await user.click(
        screen.getByRole("button", { name: /mark selected known/i }),
      );
      await waitFor(() => {
        expect(apiClientMocks.setLexicalMastery).toHaveBeenCalledWith({
          text: term,
          mastered: false,
        });
        expect(screen.getByTestId("word-inspector-mastery")).toHaveTextContent(
          "learning",
        );
        expect(screen.getByTestId("known-words")).toBeEmptyDOMElement();
      });
    },
  );

  it("reports a failed explicit mastery write", async () => {
    const user = userEvent.setup();
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });
    apiClientMocks.setLexicalMastery.mockRejectedValueOnce(
      new Error("POST /mastery?token=secret failed"),
    );

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={["/reading?source_id=epub%3Abook-one%3A0"]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    await screen.findByText("Chapter One");
    await user.click(
      screen.getByRole("button", { name: /mark selected known/i }),
    );

    await waitFor(() => {
      expect(apiClientMocks.setLexicalMastery).toHaveBeenCalledWith({
        text: "opaque",
        mastered: true,
      });
    });
    expect(
      await screen.findByText(
        "We couldn't update this word. Your previous status was restored; try again.",
      ),
    ).toBeVisible();
    expect(screen.getByTestId("known-words")).toBeEmptyDOMElement();
    expect(screen.queryByText(/token=secret/i)).toBeNull();
  });

  it("opens reading bundles without flattened sentences and tracks block-derived sentences", async () => {
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });
    readingApiMocks.getReadingBundle.mockResolvedValue({
      id: "epub:book-one:0",
      title: "Chapter One",
      source_type: "epub",
      blocks: [{ type: "paragraph", sentences: ["The rule was opaque."] }],
      metadata: {},
      study_highlights: [],
      unclear_sentences: [],
    });

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={["/reading?source_id=epub%3Abook-one%3A0"]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    expect(await screen.findByText("Chapter One")).toBeVisible();
    expect(readingApiMocks.getReadingBundle).toHaveBeenCalledWith(
      "epub:book-one:0",
      { includeSentences: false },
      null,
    );
    await waitFor(() => {
      expect(readingTrackerMocks.construct).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "epub:book-one:0",
          sentences: ["The rule was opaque."],
        }),
        expect.anything(),
      );
    });
  });

  it("renders global unfamiliar highlights from the shared highlight state", async () => {
    highlightStateMocks.studyWordSet = new Set(["government"]);
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });
    readingApiMocks.getReadingBundle.mockResolvedValue({
      id: "epub:book-one:0",
      title: "Chapter One",
      source_type: "epub",
      blocks: [
        {
          type: "paragraph",
          sentences: [
            "What impact does government spending or tax policy have on the economy?",
          ],
        },
      ],
      metadata: {},
      study_highlights: [],
      unclear_sentences: [],
    });

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={["/reading?source_id=epub%3Abook-one%3A0"]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    expect(await screen.findByTestId("study-words")).toHaveTextContent(
      "government",
    );
    expect(apiClientMocks.getUnfamiliarItems).not.toHaveBeenCalled();
  });

  it("keeps the old article mounted until the next tracker is installed", async () => {
    const user = userEvent.setup();
    const previousEnd = createDeferred<void>();
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });
    readingApiMocks.getEpubUnitsWithStatus.mockResolvedValue({ units: [] });
    readingApiMocks.getReadingBundle.mockImplementation(
      async (sourceId: string) =>
        sourceId.endsWith(":1")
          ? readingBundle(1, "Chapter Two")
          : readingBundle(0, "Chapter One"),
    );

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={["/reading?source_id=epub%3Abook-one%3A0"]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    expect(
      await screen.findByRole("heading", { name: "Chapter One" }),
    ).toBeVisible();
    await waitFor(() => {
      expect(screen.getByTestId("reader-tracker-state")).toHaveTextContent(
        "epub:book-one:0",
      );
    });
    const previousTracker = readingTrackerMocks.instances.find(
      (tracker) => tracker.sourceId === "epub:book-one:0",
    );
    expect(previousTracker).toBeDefined();
    readingTrackerMocks.end.mockImplementation((sourceId: string) =>
      sourceId === "epub:book-one:0" ? previousEnd.promise : Promise.resolve(),
    );

    await user.click(
      screen.getByRole("button", { name: "Navigate chapter two" }),
    );
    await waitFor(() => {
      expect(readingApiMocks.getReadingBundle).toHaveBeenCalledWith(
        "epub:book-one:1",
        { includeSentences: false },
        null,
      );
      expect(previousTracker?.end).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByRole("heading", { name: "Chapter One" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Chapter Two" })).toBeNull();

    await act(async () => {
      previousEnd.resolve();
      await previousEnd.promise;
    });

    expect(
      await screen.findByRole("heading", { name: "Chapter Two" }),
    ).toBeVisible();
    const chapterTwoTracker = readingTrackerMocks.instances.find(
      (tracker) => tracker.sourceId === "epub:book-one:1",
    );
    await waitFor(() => {
      expect(screen.getByTestId("reader-tracker-state")).toHaveTextContent(
        "epub:book-one:1",
      );
      expect(chapterTwoTracker?.setAnchor).toHaveBeenCalledWith({
        kind: "sentence",
        index: 0,
      });
    });
  });

  it("does not let a slower obsolete chapter replace the latest tracker", async () => {
    const user = userEvent.setup();
    const chapterTwoStart = createDeferred<void>();
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });
    readingApiMocks.getEpubUnitsWithStatus.mockResolvedValue({ units: [] });
    readingApiMocks.getReadingBundle.mockImplementation((sourceId: string) => {
      if (sourceId.endsWith(":2")) {
        return Promise.resolve(readingBundle(2, "Chapter Three"));
      }
      if (sourceId.endsWith(":1")) {
        return Promise.resolve(readingBundle(1, "Chapter Two"));
      }
      return Promise.resolve(readingBundle(0, "Chapter One"));
    });
    readingTrackerMocks.start.mockImplementation((sourceId: string) =>
      sourceId === "epub:book-one:1"
        ? chapterTwoStart.promise
        : Promise.resolve(),
    );

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={["/reading?source_id=epub%3Abook-one%3A0"]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    expect(
      await screen.findByRole("heading", { name: "Chapter One" }),
    ).toBeVisible();
    await waitFor(() => {
      expect(screen.getByTestId("reader-tracker-state")).toHaveTextContent(
        "epub:book-one:0",
      );
    });
    await user.click(
      screen.getByRole("button", { name: "Navigate chapter two" }),
    );
    await waitFor(() => {
      const chapterTwoTracker = readingTrackerMocks.instances.find(
        (tracker) => tracker.sourceId === "epub:book-one:1",
      );
      expect(chapterTwoTracker?.start).toHaveBeenCalledTimes(1);
    });
    const chapterTwoTracker = readingTrackerMocks.instances.find(
      (tracker) => tracker.sourceId === "epub:book-one:1",
    );
    expect(chapterTwoTracker).toBeDefined();

    await user.click(
      screen.getByRole("button", { name: "Publish visible anchor" }),
    );
    expect(chapterTwoTracker?.setAnchor).not.toHaveBeenCalled();

    await user.click(
      screen.getByRole("button", { name: "Navigate chapter three" }),
    );

    expect(
      await screen.findByRole("heading", { name: "Chapter Three" }),
    ).toBeVisible();
    const chapterThreeTracker = readingTrackerMocks.instances.find(
      (tracker) => tracker.sourceId === "epub:book-one:2",
    );
    await waitFor(() => {
      expect(screen.getByTestId("reader-tracker-state")).toHaveTextContent(
        "epub:book-one:2",
      );
      expect(chapterThreeTracker?.setAnchor).toHaveBeenCalledWith({
        kind: "sentence",
        index: 0,
      });
    });

    await act(async () => {
      chapterTwoStart.resolve();
      await chapterTwoStart.promise;
    });
    await waitFor(() => {
      expect(chapterTwoTracker?.end).toHaveBeenCalledTimes(1);
    });

    expect(screen.queryByRole("heading", { name: "Chapter Two" })).toBeNull();
    expect(screen.getByTestId("reader-tracker-state")).toHaveTextContent(
      "epub:book-one:2",
    );
    expect(chapterTwoTracker?.setAnchor).not.toHaveBeenCalled();
    expect(readingTrackerMocks.construct).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "epub:book-one:2" }),
      expect.anything(),
    );
  });

  it("disposes a tracker that fails to start without exposing it", async () => {
    const user = userEvent.setup();
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });
    readingApiMocks.getEpubUnitsWithStatus.mockResolvedValue({ units: [] });
    readingApiMocks.getReadingBundle.mockImplementation(
      async (sourceId: string) =>
        sourceId.endsWith(":1")
          ? readingBundle(1, "Chapter Two")
          : readingBundle(0, "Chapter One"),
    );
    readingTrackerMocks.start.mockImplementation((sourceId: string) =>
      sourceId === "epub:book-one:1"
        ? Promise.reject(new Error("tracker start failed"))
        : Promise.resolve(),
    );

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={["/reading?source_id=epub%3Abook-one%3A0"]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    expect(
      await screen.findByRole("heading", { name: "Chapter One" }),
    ).toBeVisible();
    await waitFor(() => {
      expect(screen.getByTestId("reader-tracker-state")).toHaveTextContent(
        "epub:book-one:0",
      );
    });

    await user.click(
      screen.getByRole("button", { name: "Navigate chapter two" }),
    );
    await waitFor(() => {
      const failedTracker = readingTrackerMocks.instances.find(
        (tracker) => tracker.sourceId === "epub:book-one:1",
      );
      expect(failedTracker?.end).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("reader-tracker-state")).toHaveTextContent(
        "missing",
      );
    });
    const failedTracker = readingTrackerMocks.instances.find(
      (tracker) => tracker.sourceId === "epub:book-one:1",
    );

    await user.click(
      screen.getByRole("button", { name: "Publish visible anchor" }),
    );

    expect(failedTracker?.setAnchor).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "Chapter Two" })).toBeNull();
  });

  it("defers and paginates TOC progress until the TOC opens", async () => {
    const user = userEvent.setup();
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });
    readingApiMocks.getReadingBundle.mockResolvedValue({
      id: "epub:book-one:1",
      title: "Chapter Two",
      source_type: "epub",
      blocks: [],
      sentences: [],
      metadata: {
        source_item_id: "book-one",
        toc: [
          {
            id: "chapter-1",
            title: "Chapter One",
            source_id: "epub:book-one:0",
          },
          {
            id: "chapter-2",
            title: "Chapter Two",
            source_id: "epub:book-one:1",
          },
        ],
      },
      study_highlights: [],
      unclear_sentences: [],
    });
    readingApiMocks.getEpubUnitsWithStatus
      .mockResolvedValueOnce({
        units: [
          {
            source_id: "epub:book-one:0",
            status: "completed",
            sentence_count: 10,
            content_progress: { current_index: 10, total: 10 },
          },
        ],
        offset: 0,
        total_units: 2,
        has_more: true,
      })
      .mockResolvedValueOnce({
        units: [
          {
            source_id: "epub:book-one:1",
            status: "in_progress",
            sentence_count: 20,
            content_progress: { current_index: 5, total: 20 },
          },
        ],
        offset: 1,
        total_units: 2,
        has_more: false,
      });

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={["/reading?source_id=epub%3Abook-one%3A1"]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    expect(await screen.findByText("Chapter Two")).toBeVisible();
    expect(readingApiMocks.getEpubUnitsWithStatus).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Open TOC" }));

    await waitFor(() => {
      expect(readingApiMocks.getEpubUnitsWithStatus).toHaveBeenCalledWith(
        "book-one",
        { limit: 200, offset: 0 },
        null,
      );
      expect(readingApiMocks.getEpubUnitsWithStatus).toHaveBeenCalledWith(
        "book-one",
        { limit: 200, offset: 1 },
        null,
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId("toc-progress-props")).toHaveTextContent(
        '"epub:book-one:0":{"status":"completed","progressPercent":100}',
      );
    });
  });

  it("passes an enriched TOC with parsed units nested below official sections", async () => {
    const user = userEvent.setup();
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });
    readingApiMocks.getReadingBundle.mockResolvedValue({
      id: "epub:book-one@u2:4",
      title: "Studying Scarcity",
      source_type: "epub",
      blocks: [],
      sentences: [],
      metadata: {
        source_item_id: "book-one",
        toc: [
          {
            id: "what-is-economics",
            title: "What is Economics?",
            source_id: "epub:book-one@u2:3",
            chapter_index: 3,
          },
          {
            id: "trade-offs",
            title: "Trade-Offs and Opportunity Cost",
            source_id: "epub:book-one@u2:8",
            chapter_index: 8,
          },
        ],
      },
      study_highlights: [],
      unclear_sentences: [],
    });
    readingApiMocks.getEpubUnitsWithStatus.mockResolvedValue({
      units: [
        {
          index: 3,
          title: "WHAT IS ECONOMICS?",
          source_id: "epub:book-one@u2:3",
        },
        {
          index: 4,
          title: "STUDYING SCARCITY",
          source_id: "epub:book-one@u2:4",
        },
        { index: 5, title: "MICROECONOMICS", source_id: "epub:book-one@u2:5" },
        {
          index: 8,
          title: "TRADE-OFFS AND OPPORTUNITY COST",
          source_id: "epub:book-one@u2:8",
        },
      ],
    });

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={["/reading?source_id=epub%3Abook-one%40u2%3A4"]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    expect(await screen.findByText("Studying Scarcity")).toBeVisible();
    expect(readingApiMocks.getEpubUnitsWithStatus).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Open TOC" }));
    await waitFor(() => {
      expect(screen.getByTestId("toc-props")).toHaveTextContent(
        '"title":"STUDYING SCARCITY","source_id":"epub:book-one@u2:4"',
      );
      expect(screen.getByTestId("toc-props")).toHaveTextContent(
        '"title":"MICROECONOMICS","source_id":"epub:book-one@u2:5"',
      );
    });
  });

  it("refreshes TOC progress after the current EPUB progress changes", async () => {
    const user = userEvent.setup();
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });
    readingApiMocks.getReadingBundle.mockResolvedValue({
      id: "epub:book-one:1",
      title: "Chapter Two",
      source_type: "epub",
      blocks: [],
      sentences: [],
      metadata: {
        source_item_id: "book-one",
        toc: [
          {
            id: "chapter-1",
            title: "Chapter One",
            source_id: "epub:book-one:0",
          },
          {
            id: "chapter-2",
            title: "Chapter Two",
            source_id: "epub:book-one:1",
          },
        ],
      },
      study_highlights: [],
      unclear_sentences: [],
    });
    readingApiMocks.getEpubUnitsWithStatus
      .mockResolvedValueOnce({
        units: [
          {
            source_id: "epub:book-one:1",
            status: "in_progress",
            sentence_count: 20,
            content_progress: { current_index: 5, total: 20 },
          },
        ],
      })
      .mockResolvedValueOnce({
        units: [
          {
            source_id: "epub:book-one:1",
            status: "completed",
            sentence_count: 20,
            content_progress: { current_index: 20, total: 20 },
          },
        ],
      });

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={["/reading?source_id=epub%3Abook-one%3A1"]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    expect(await screen.findByText("Chapter Two")).toBeVisible();
    expect(readingApiMocks.getEpubUnitsWithStatus).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Open TOC" }));
    await waitFor(() => {
      expect(screen.getByTestId("toc-progress-props")).toHaveTextContent(
        '"epub:book-one:1":{"status":"in_progress","progressPercent":25}',
      );
    });

    act(() => {
      notifyContentProgressChanged({
        sourceType: "epub",
        sourceId: "epub:book-one:1",
        status: "finished",
        origin: "web",
      });
    });

    await waitFor(() => {
      expect(readingApiMocks.getEpubUnitsWithStatus).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId("toc-progress-props")).toHaveTextContent(
        '"epub:book-one:1":{"status":"completed","progressPercent":100}',
      );
    });
  });

  it("loads lookup-log pages only after the drawer opens", async () => {
    const user = userEvent.setup();
    const idleCallbacks: IdleRequestCallback[] = [];
    vi.stubGlobal(
      "requestIdleCallback",
      vi.fn((callback: IdleRequestCallback) => {
        idleCallbacks.push(callback);
        return idleCallbacks.length;
      }),
    );
    vi.stubGlobal("cancelIdleCallback", vi.fn());

    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });
    readingApiMocks.getReadingBundle.mockResolvedValue({
      id: "epub:book-one:0",
      title: "Chapter One",
      source_type: "epub",
      blocks: [{ type: "paragraph", sentences: ["The rule was opaque."] }],
      metadata: {},
      study_highlights: [],
      unclear_sentences: [],
    });
    apiClientMocks.getVocabularyLookupLogs
      .mockResolvedValueOnce(
        Array.from({ length: 200 }, (_, index) => ({
          id: index + 1,
          word: `word-${index}`,
          context_sentence: "The rule was opaque.",
          source_id: "epub:book-one:0",
          created_at: "2026-06-11T00:00:00Z",
        })),
      )
      .mockResolvedValueOnce([]);

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={["/reading?source_id=epub%3Abook-one%3A0"]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Chapter One")).toBeVisible();
    });
    expect(apiClientMocks.getVocabularyLookupLogs).not.toHaveBeenCalled();

    await user.click(screen.getByTitle("Expand lookup list"));
    await waitFor(() => {
      expect(apiClientMocks.getVocabularyLookupLogs).toHaveBeenCalledTimes(1);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(idleCallbacks).toHaveLength(0);
    expect(apiClientMocks.getVocabularyLookupLogs).toHaveBeenCalledTimes(1);
    expect(apiClientMocks.getVocabularyLookupLogs).toHaveBeenCalledWith(
      "epub:book-one:0",
      200,
      0,
      "unit",
    );

    await user.click(screen.getAllByRole("button", { name: "Load more" })[0]);
    await waitFor(() => {
      expect(apiClientMocks.getVocabularyLookupLogs).toHaveBeenCalledTimes(2);
    });
  }, 15_000);

  it("hydrates a matching prior-model lookup under the canonical EPUB unit", async () => {
    const artifactId = "0123456789abcdef";
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });
    readingApiMocks.getReadingBundle.mockResolvedValue({
      id: `epub:${artifactId}@u4:7`,
      title: "Canonical Chapter",
      source_type: "epub",
      blocks: [
        {
          type: "paragraph",
          sentences: [
            "A retained sentence.",
            "A repeated sentence.",
            "A repeated sentence.",
          ],
        },
      ],
      metadata: {},
      study_highlights: ["retained"],
      unclear_sentences: [],
    });
    apiClientMocks.getVocabularyLookupLogs.mockResolvedValue([
      {
        id: 601,
        word: "retained",
        context_sentence: "A retained sentence.",
        source_id: `epub:${artifactId}@u3:2`,
        created_at: "2026-06-11T00:00:00Z",
      },
      {
        id: 602,
        word: "leaked",
        context_sentence: "A retained sentence.",
        source_id: `epub:${artifactId}@u4:8`,
        created_at: "2026-06-11T00:00:00Z",
      },
      {
        id: 603,
        word: "ambiguous",
        context_sentence: "A repeated sentence.",
        source_id: `epub:${artifactId}@u3:2`,
        created_at: "2026-06-11T00:00:00Z",
      },
    ]);

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={[`/reading?source_id=epub%3A${artifactId}%40u3%3A2`]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    expect(await screen.findByText("Canonical Chapter")).toBeVisible();
    await waitFor(() => {
      expect(screen.getByTestId("study-words")).toHaveTextContent("retained");
    });
    expect(screen.getByTestId("study-words")).not.toHaveTextContent("leaked");
    expect(screen.getByTestId("study-words")).not.toHaveTextContent(
      "ambiguous",
    );
    expect(apiClientMocks.getVocabularyLookupLogs).not.toHaveBeenCalled();
  });

  it("does not show the custom wordbook import banner after it is dismissed", async () => {
    const user = userEvent.setup();
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });

    const { unmount } = render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={["/reading?source_id=epub%3Abook-one%3A0"]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    expect(
      await screen.findByText(
        /No custom wordbook imported yet\. Go to Settings to import your own list\./i,
      ),
    ).toBeVisible();

    await user.click(
      screen.getByRole("button", { name: /dismiss custom wordbook banner/i }),
    );
    expect(
      screen.queryByText(
        /No custom wordbook imported yet\. Go to Settings to import your own list\./i,
      ),
    ).not.toBeInTheDocument();

    unmount();

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={["/reading?source_id=epub%3Abook-one%3A0"]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    await screen.findByRole("button", { name: /mark opaque/i });
    expect(
      screen.queryByText(
        /No custom wordbook imported yet\. Go to Settings to import your own list\./i,
      ),
    ).not.toBeInTheDocument();
  });

  it("stops loading and explains a terminal EPUB learning migration blocker", async () => {
    const user = userEvent.setup();
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });
    readingApiMocks.getReadingBundle.mockRejectedValue({
      status: 422,
      code: "epub.migration.blocked",
      params: { index_status: "migration_blocked" },
    });

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={["/reading?source_id=epub%3Ablocked-book%40u5%3A0"]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /saved reading and review positions are being migrated.*learning data is preserved/i,
    );
    expect(screen.queryByText(/loading article/i)).not.toBeInTheDocument();
    expect(readingApiMocks.getReadingBundle).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /try again/i }));
    await waitFor(() => {
      expect(readingApiMocks.getReadingBundle).toHaveBeenCalledTimes(2);
    });
  });

  it.each(["pending", "unavailable"])(
    "opens the requested saved directory while the catalog is %s",
    async (catalogState) => {
      const catalog = createDeferred<{ items: [] }>();
      readingApiMocks.getEpubCatalog.mockImplementation(() =>
        catalogState === "pending"
          ? catalog.promise
          : Promise.reject(new Error("catalog unavailable")),
      );
      readingApiMocks.getEpubUnitsWithStatus.mockResolvedValue({
        units: [
          {
            source_id: "epub:book-one:0",
            title: "Chapter One",
            sentence_count: 12,
          },
        ],
      });

      render(
        <StrictMode>
          <ToastProvider>
            <MemoryRouter initialEntries={["/reading?book_id=book-one"]}>
              <ReadingMode />
            </MemoryRouter>
          </ToastProvider>
        </StrictMode>,
      );

      expect(
        await screen.findByRole("heading", { name: "Chapter One" }),
      ).toBeVisible();
      expect(readingApiMocks.getEpubUnitsWithStatus).toHaveBeenCalledWith(
        "book-one",
        { limit: 80, offset: 0 },
        null,
      );
      expect(screen.queryByText(/loading library/i)).not.toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    },
  );

  it.each([false, true])(
    "keeps catalog failure feedback only when it is required (open article: %s)",
    async (openArticle) => {
      readingApiMocks.getEpubCatalog.mockRejectedValue({ status: 503 });
      readingApiMocks.getReadingBundle.mockResolvedValue(
        readingBundle(0, "Available chapter"),
      );
      render(
        <ToastProvider>
          <MemoryRouter
            initialEntries={[
              openArticle
                ? "/reading?source_id=epub%3Abook-one%3A0"
                : "/reading",
            ]}
          >
            <ReadingMode />
          </MemoryRouter>
        </ToastProvider>,
      );
      if (openArticle) {
        expect(await screen.findByText("Available chapter")).toBeVisible();
        await waitFor(() => {
          expect(readingApiMocks.getEpubCatalog).toHaveBeenCalled();
        });
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      } else {
        expect(await screen.findByRole("alert")).toBeVisible();
        expect(readingApiMocks.getEpubUnitsWithStatus).not.toHaveBeenCalled();
      }
    },
  );

  it("shows a loading state instead of the empty state while the requested directory is pending", async () => {
    const catalog = createDeferred<{
      items: Array<{ id: string; title: string; size_bytes: number }>;
    }>();
    const units = createDeferred<{ units: [] }>();
    readingApiMocks.getEpubCatalog.mockReturnValue(catalog.promise);
    readingApiMocks.getEpubUnitsWithStatus.mockReturnValue(units.promise);

    render(
      <ToastProvider>
        <MemoryRouter initialEntries={["/reading?book_id=book-one"]}>
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    expect(await screen.findByText(/loading library/i)).toBeVisible();
    expect(
      screen.queryByText(/no articles available/i),
    ).not.toBeInTheDocument();

    await waitFor(() => {
      expect(readingApiMocks.getEpubUnitsWithStatus).toHaveBeenCalledWith(
        "book-one",
        { limit: 80, offset: 0 },
        null,
      );
    });
    catalog.resolve({
      items: [{ id: "book-one", title: "Book One", size_bytes: 1024 }],
    });
    units.resolve({ units: [] });
    expect(await screen.findByText(/no articles available/i)).toBeVisible();
  });

  it("marks a chapter as read from the card action without opening it", async () => {
    const user = userEvent.setup();
    readingApiMocks.getEpubCatalog.mockResolvedValue({
      items: [{ id: "book-one", title: "Book One", size_bytes: 1024 }],
    });
    readingApiMocks.getEpubUnitsWithStatus.mockResolvedValue({
      units: [
        {
          source_id: "epub:book-one:0",
          title: "Chapter One",
          sentence_count: 12,
          progress_total: 12,
          progress_unit: "sentence",
          status: "not_started",
        },
      ],
    });

    render(
      <ToastProvider>
        <MemoryRouter initialEntries={["/reading?book_id=book-one"]}>
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    await screen.findByText("Chapter One");

    await user.click(
      screen.getByRole("button", { name: /mark chapter one as read/i }),
    );

    expect(readingApiMocks.markReadingUnitCompleted).toHaveBeenCalledWith({
      sourceId: "epub:book-one:0",
      sourceType: "epub",
      anchorKind: "sentence",
      total: 12,
      settings: null,
    });
    expect(readingApiMocks.getReadingBundle).not.toHaveBeenCalled();
    expect((await screen.findAllByText("Completed")).length).toBeGreaterThan(0);
  });

  it("loads reading unit pages incrementally", async () => {
    const user = userEvent.setup();
    readingApiMocks.getEpubCatalog.mockResolvedValue({
      items: [{ id: "book-one", title: "Book One", size_bytes: 1024 }],
    });
    readingApiMocks.getEpubUnitsWithStatus.mockImplementation(
      async (_bookId: string, options?: { offset?: number }) => {
        if ((options?.offset || 0) === 0) {
          return {
            total_units: 2,
            offset: 0,
            limit: 80,
            has_more: true,
            units: [
              {
                source_id: "epub:book-one:0",
                title: "Chapter One",
                sentence_count: 12,
                progress_total: 12,
                progress_unit: "sentence",
                status: "not_started",
              },
            ],
          };
        }
        return {
          total_units: 2,
          offset: 1,
          limit: 80,
          has_more: false,
          units: [
            {
              source_id: "epub:book-one:1",
              title: "Chapter Two",
              sentence_count: 8,
              progress_total: 8,
              progress_unit: "sentence",
              status: "not_started",
            },
          ],
        };
      },
    );

    render(
      <ToastProvider>
        <MemoryRouter initialEntries={["/reading?book_id=book-one"]}>
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    await screen.findByText("Chapter One");
    expect(screen.queryByText("Chapter Two")).not.toBeInTheDocument();
    expect(readingApiMocks.getEpubUnitsWithStatus).toHaveBeenCalledWith(
      "book-one",
      { limit: 80, offset: 0 },
      null,
    );

    await user.click(
      screen.getByRole("button", { name: /load more chapters/i }),
    );

    await screen.findByText("Chapter Two");
    expect(readingApiMocks.getEpubUnitsWithStatus).toHaveBeenLastCalledWith(
      "book-one",
      { limit: 80, offset: 1 },
      null,
    );
  });

  it("starts article review with its targets instead of persisted lookup logs", async () => {
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });
    readingApiMocks.getReadingBundle.mockResolvedValue({
      id: "epub:book-one:0",
      title: "Chapter One",
      source_type: "epub",
      blocks: [],
      sentences: ["A stale word appears."],
      metadata: {},
      study_highlights: [],
      unclear_sentences: [],
    });
    apiClientMocks.getVocabularyLookupLogs.mockResolvedValue([
      {
        id: 100,
        word: "stale word",
        context_sentence: "A stale word appears.",
        source_id: "epub:book-one:0",
        created_at: "2026-06-11T00:00:00Z",
      },
    ]);

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={[
            "/reading?source_id=epub%3Abook-one%3A0&review_item_id=12&review_mode=content_review",
          ]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    expect(
      await screen.findByRole("button", { name: /mark opaque/i }),
    ).toBeVisible();
    await waitFor(() => {
      expect(apiClientMocks.getVocabularyLookupLogs).toHaveBeenCalled();
    });

    const reviewSidebar = getArticleReviewSidebar();
    expect(within(reviewSidebar).getByText("opaque")).toBeVisible();
    expect(within(reviewSidebar).getByText("To review")).toBeVisible();
    expect(
      within(reviewSidebar).queryByText("stale word"),
    ).not.toBeInTheDocument();
  });

  it("keeps the review reader hidden until its session resume target is ready", async () => {
    const sessionStart = createDeferred<Record<string, unknown>>();
    const defaultPost = apiAuthMocks.apiPost.getMockImplementation();
    apiAuthMocks.apiPost.mockImplementation((...args) => {
      if (String(args[0]).endsWith("/items/12/sessions")) {
        return sessionStart.promise;
      }
      return defaultPost?.(...args);
    });
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });
    readingApiMocks.getReadingBundle.mockResolvedValue(
      readingBundle(0, "Chapter One", 1),
    );

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={[
            "/reading?source_id=epub%3Abook-one%3A0&review_item_id=12&review_mode=content_review",
          ]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    const reader = await screen.findByTestId("reader-view");
    expect(reader.closest(".review-study-highlights")).not.toBeNull();
    await waitFor(() => {
      expect(reader.closest('[aria-hidden="true"]')).not.toBeNull();
    });

    await act(async () => {
      sessionStart.resolve({
        session_id: 42,
        item: {
          id: 12,
          unit_source_id: "epub:book-one:0",
          source_type: "epub",
          title: "Chapter One",
          due_at: "2026-08-10T00:00:00Z",
          enrolled_at: "2026-08-09T00:00:00Z",
          metadata: {},
        },
        resumed: true,
        progress: { sentence_index: 0 },
        signals: [],
        highlight_sentence_indexes: [1],
      });
    });

    await waitFor(() => {
      expect(readerViewMocks.resumeSentenceIndexOverrides).toContain(1);
    });
    act(() => {
      readerViewMocks.publishVisibleRange?.({ start: 1, end: 1 });
    });
    await waitFor(() => {
      expect(reader.closest('[aria-hidden="true"]')).toBeNull();
    });
  });

  it("deepens only the current article-review targets", async () => {
    const defaultPost = apiAuthMocks.apiPost.getMockImplementation();
    apiAuthMocks.apiPost.mockImplementation((...args) => {
      if (String(args[0]).endsWith("/items/12/sessions")) {
        return Promise.resolve({
          session_id: 42,
          item: {
            id: 12,
            unit_source_id: "epub:book-one:0",
            source_type: "epub",
            title: "Chapter One",
            due_at: "2026-08-10T00:00:00Z",
            enrolled_at: "2026-08-09T00:00:00Z",
            metadata: {},
          },
          resumed: false,
          progress: { sentence_index: 0 },
          signals: [],
          review_targets: [
            {
              query_type: "word",
              normalized_query: "opaque",
              sentence_index: 0,
              sentence_text: "The rule was opaque.",
            },
            {
              query_type: "phrase",
              normalized_query: "big deal",
              sentence_index: 1,
              sentence_text: "It was a big deal.",
            },
          ],
          highlight_sentence_indexes: [0, 1],
        });
      }
      return defaultPost?.(...args);
    });
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });
    readingApiMocks.getReadingBundle.mockResolvedValue({
      id: "epub:book-one:0",
      title: "Chapter One",
      source_type: "epub",
      blocks: [],
      sentences: ["The rule was opaque.", "It was a big deal."],
      metadata: {},
      study_highlights: ["legacy", "old phrase"],
      unclear_sentences: [],
    });

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={[
            "/reading?source_id=epub%3Abook-one%3A0&review_item_id=12&review_mode=content_review",
          ]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    await screen.findByText(/Review session #42 is active/i);
    expect(screen.getByTestId("reader-view")).toHaveAttribute(
      "data-interactive-lookup-scope",
      "highlighted",
    );
    await waitFor(() => {
      expect(screen.getByTestId("study-words")).toHaveTextContent(
        "legacy, opaque",
      );
      expect(screen.getByTestId("study-phrases")).toHaveTextContent(
        "big deal, old phrase",
      );
      expect(screen.getByTestId("emphasized-study-words")).toHaveTextContent(
        "opaque",
      );
      expect(
        screen.getByTestId("emphasized-study-words"),
      ).not.toHaveTextContent("legacy");
      expect(screen.getByTestId("emphasized-study-phrases")).toHaveTextContent(
        "big deal",
      );
      expect(
        screen.getByTestId("emphasized-study-phrases"),
      ).not.toHaveTextContent("old phrase");
    });
  });

  it("uses session evidence for desktop previous and next highlight jumps", async () => {
    const user = userEvent.setup();
    const defaultPost = apiAuthMocks.apiPost.getMockImplementation();
    apiAuthMocks.apiPost.mockImplementation((...args) => {
      if (String(args[0]).endsWith("/items/12/sessions")) {
        return Promise.resolve({
          session_id: 42,
          item: {
            id: 12,
            unit_source_id: "epub:book-one:0",
            source_type: "epub",
            title: "Chapter One",
            due_at: "2026-08-10T00:00:00Z",
            enrolled_at: "2026-08-09T00:00:00Z",
            metadata: {},
          },
          resumed: false,
          progress: { sentence_index: 0 },
          signals: [],
          highlight_sentence_indexes: [0, 1],
        });
      }
      return defaultPost?.(...args);
    });
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });
    readingApiMocks.getReadingBundle.mockResolvedValue(
      readingBundle(0, "Chapter One"),
    );

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={[
            "/reading?source_id=epub%3Abook-one%3A0&review_item_id=12&review_mode=content_review",
          ]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    expect(
      await screen.findByTestId("word-inspector-vocabulary-actions"),
    ).toHaveTextContent("hidden");
    await screen.findByText(/Review session #42 is active/i);

    const previous = screen.getByRole("button", {
      name: "Previous article highlight",
    });
    const next = screen.getByRole("button", {
      name: "Next article highlight",
    });
    expect(previous).toBeDisabled();
    expect(next).toBeEnabled();

    await user.click(next);
    await waitFor(() => expect(next).toBeDisabled());
    expect(previous).toBeEnabled();

    act(() => {
      readerViewMocks.publishVisibleRange?.({ start: 0, end: 1 });
    });
    await waitFor(
      () => {
        expect(apiAuthMocks.apiPut).toHaveBeenCalledWith(
          "/api/reading-review/sessions/42/progress",
          { progress: { sentence_index: 1 } },
        );
      },
      { timeout: 1500 },
    );
  });

  it("does not overwrite resumed review progress before reaching it", async () => {
    const sessionStart = createDeferred<Record<string, unknown>>();
    const defaultPost = apiAuthMocks.apiPost.getMockImplementation();
    apiAuthMocks.apiPost.mockImplementation((...args) => {
      if (String(args[0]).endsWith("/items/12/sessions")) {
        return sessionStart.promise;
      }
      return defaultPost?.(...args);
    });
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });
    readingApiMocks.getReadingBundle.mockResolvedValue({
      id: "epub:book-one:0",
      title: "Chapter One",
      source_type: "epub",
      blocks: [],
      sentences: Array.from({ length: 8 }, (_, index) => `Sentence ${index}.`),
      metadata: {},
      study_highlights: [],
      unclear_sentences: [],
    });

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={[
            "/reading?source_id=epub%3Abook-one%3A0&review_item_id=12&review_mode=content_review",
          ]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    await screen.findByTestId("reader-view");
    await waitFor(() =>
      expect(readerViewMocks.publishVisibleRange).not.toBeNull(),
    );
    act(() => {
      readerViewMocks.publishVisibleRange?.({ start: 0, end: 0 });
    });
    await act(async () => {
      sessionStart.resolve({
        session_id: 42,
        item: {
          id: 12,
          unit_source_id: "epub:book-one:0",
          source_type: "epub",
          title: "Chapter One",
          due_at: "2026-08-10T00:00:00Z",
          enrolled_at: "2026-08-09T00:00:00Z",
          metadata: {},
        },
        resumed: true,
        progress: { sentence_index: 7 },
        signals: [],
      });
    });
    await screen.findByText(/Review session #42 is active/i);

    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 900));
    });
    expect(apiAuthMocks.apiPut).not.toHaveBeenCalled();

    act(() => {
      readerViewMocks.publishVisibleRange?.({ start: 7, end: 7 });
    });
    await waitFor(
      () => {
        expect(apiAuthMocks.apiPut).toHaveBeenCalledWith(
          "/api/reading-review/sessions/42/progress",
          { progress: { sentence_index: 7 } },
        );
      },
      { timeout: 1500 },
    );
  });

  it("keeps saved review signals alongside baseline study highlights", async () => {
    const user = userEvent.setup();
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });
    readingApiMocks.getReadingBundle.mockResolvedValue({
      id: "epub:book-one:0",
      title: "Chapter One",
      source_type: "epub",
      blocks: [],
      sentences: ["The rule was opaque."],
      metadata: {},
      study_highlights: ["baselineword", "baseline phrase"],
      unclear_sentences: [],
    });
    highlightStateMocks.studyWordSet = new Set(["globalword"]);
    highlightStateMocks.studyPhraseSet = new Set(["global phrase"]);
    apiClientMocks.getVocabularyLookupLogs.mockResolvedValue([
      {
        id: 101,
        word: "persistedword",
        context_sentence: "The rule was opaque.",
        source_id: "epub:book-one:0",
        created_at: "2026-06-11T00:00:00Z",
      },
    ]);

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={[
            "/reading?source_id=epub%3Abook-one%3A0&review_item_id=12&review_mode=content_review",
          ]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    await screen.findByRole("button", { name: /mark opaque/i });
    await waitFor(() => {
      expect(screen.getByTestId("study-words")).toHaveTextContent(
        "baselineword",
      );
      expect(screen.getByTestId("study-words")).toHaveTextContent("globalword");
      expect(screen.getByTestId("study-words")).toHaveTextContent(
        "persistedword",
      );
      expect(screen.getByTestId("study-phrases")).toHaveTextContent(
        "baseline phrase",
      );
      expect(screen.getByTestId("study-phrases")).toHaveTextContent(
        "global phrase",
      );
    });

    await user.click(screen.getByRole("button", { name: /mark opaque/i }));
    expect(
      await within(getArticleReviewSidebar()).findByText("opaque"),
    ).toBeVisible();
    expect(screen.getByTestId("study-words")).toHaveTextContent("opaque");

    expect(screen.getByTestId("study-words")).toHaveTextContent("baselineword");
    expect(screen.getByTestId("study-words")).toHaveTextContent("globalword");
    expect(screen.getByTestId("study-words")).toHaveTextContent(
      "persistedword",
    );
    expect(screen.getByTestId("study-words")).toHaveTextContent("opaque");
    expect(screen.getByTestId("study-phrases")).toHaveTextContent(
      "baseline phrase",
    );
    expect(screen.getByTestId("study-phrases")).toHaveTextContent(
      "global phrase",
    );
    expect(within(getArticleReviewSidebar()).getByText("opaque")).toBeVisible();
    expect(
      within(getArticleReviewSidebar()).queryByRole("button", {
        name: /clear all/i,
      }),
    ).not.toBeInTheDocument();

    const latestExplainerOptions = sharedMocks.useWordExplainer.mock.calls
      .at(-1)
      ?.at(0) as
      | {
          onLookupLogged?: (payload: {
            lookupWord: string;
            selectedText: string;
            contextSentence: string;
            sourceType: string;
            sourceId?: string | null;
          }) => void;
        }
      | undefined;
    act(() => {
      latestExplainerOptions?.onLookupLogged?.({
        lookupWord: "opaque",
        selectedText: "opaque",
        contextSentence: "The rule was opaque.",
        sourceType: "epub",
        sourceId: "epub:book-one:0",
      });
    });

    expect(within(getArticleReviewSidebar()).getByText("opaque")).toBeVisible();
    expect(
      within(getArticleReviewSidebar()).getByText("Looked up again"),
    ).toBeVisible();
  });

  it("saves a review signal immediately and completes by session id", async () => {
    const user = userEvent.setup();
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });
    readingApiMocks.getReadingBundle.mockResolvedValue({
      id: "epub:book-one:0",
      title: "Chapter One",
      source_type: "epub",
      blocks: [],
      sentences: ["The rule was opaque."],
      metadata: {},
      study_highlights: [],
      unclear_sentences: [],
    });
    apiClientMocks.getVocabularyLookupLogs.mockResolvedValue([
      {
        id: 100,
        word: "stale word",
        context_sentence: "A stale word appears.",
        source_id: "epub:book-one:0",
        created_at: "2026-06-11T00:00:00Z",
      },
    ]);

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={[
            "/reading?source_id=epub%3Abook-one%3A0&review_item_id=12&review_mode=content_review",
          ]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    await screen.findByRole("button", { name: /mark opaque/i });
    await waitFor(() => {
      expect(screen.getByText(/Review session #42 is active/i)).toBeVisible();
    });
    reviewActivityMocks.stop.mockClear();

    await user.click(screen.getByRole("button", { name: /mark opaque/i }));

    const reviewSidebar = getArticleReviewSidebar();
    expect(await within(reviewSidebar).findByText("opaque")).toBeVisible();
    expect(within(reviewSidebar).getByText("Looked up again")).toBeVisible();
    expect(
      within(reviewSidebar).queryByText("stale word"),
    ).not.toBeInTheDocument();

    await waitFor(() => {
      const signalCall = apiAuthMocks.apiPost.mock.calls.find(([url]) =>
        String(url).endsWith("/sessions/42/signals"),
      );
      expect(signalCall?.[1]).toEqual({
        unit_source_id: "epub:book-one:0",
        sentence_index: 0,
        sentence_text: "The rule was opaque.",
        query: "opaque",
        metadata: { source_id: "epub:book-one:0" },
      });
    });

    await user.click(screen.getByRole("button", { name: /complete & next/i }));

    await waitFor(() => {
      expect(apiAuthMocks.apiPost).toHaveBeenCalledWith(
        "/api/reading-review/sessions/42/complete",
        {},
      );
      expect(reviewActivityMocks.stop).toHaveBeenCalledWith("route_exit");
    });
    expect(apiAuthMocks.apiPost).not.toHaveBeenCalledWith(
      "/api/vocabulary/log",
      expect.anything(),
    );
  });

  it("keeps Article Review activity running when completion fails", async () => {
    const user = userEvent.setup();
    const defaultPost = apiAuthMocks.apiPost.getMockImplementation();
    apiAuthMocks.apiPost.mockImplementation((...args) => {
      if (String(args[0]).endsWith("/sessions/42/complete")) {
        return Promise.reject(new Error("complete failed"));
      }
      return defaultPost?.(...args);
    });
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={[
            "/reading?source_id=epub%3Abook-one%3A0&review_item_id=12&review_mode=content_review",
          ]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    await screen.findByText(/Review session #42 is active/i);
    reviewActivityMocks.stop.mockClear();
    await user.click(screen.getByRole("button", { name: /complete & next/i }));

    expect(
      await screen.findByText(
        "We couldn't complete this review. Your work is still open; try again.",
      ),
    ).toBeVisible();
    expect(reviewActivityMocks.stop).not.toHaveBeenCalled();
    expect(reviewActivityMocks.options.at(-1)).toEqual(
      expect.objectContaining({
        item: expect.objectContaining({
          reviewKind: "article",
          reviewSessionId: "42",
        }),
      }),
    );
  });

  it("waits for an in-flight review signal before enabling Complete", async () => {
    const user = userEvent.setup();
    const signalWrite = createDeferred<Record<string, unknown>>();
    const defaultPost = apiAuthMocks.apiPost.getMockImplementation();
    apiAuthMocks.apiPost.mockImplementation((...args) => {
      if (String(args[0]).endsWith("/sessions/42/signals")) {
        return signalWrite.promise;
      }
      return defaultPost?.(...args);
    });
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });
    readingApiMocks.getReadingBundle.mockResolvedValue({
      id: "epub:book-one:0",
      title: "Chapter One",
      source_type: "epub",
      blocks: [],
      sentences: ["The rule was opaque."],
      metadata: {},
      study_highlights: [],
      unclear_sentences: [],
    });

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={[
            "/reading?source_id=epub%3Abook-one%3A0&review_item_id=12&review_mode=content_review",
          ]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    await screen.findByText(/Review session #42 is active/i);
    await user.click(screen.getByRole("button", { name: /mark opaque/i }));

    const completeButton = screen.getByRole("button", {
      name: /complete & next/i,
    });
    await waitFor(() => expect(completeButton).toBeDisabled());
    expect(apiAuthMocks.apiPost).not.toHaveBeenCalledWith(
      "/api/reading-review/sessions/42/complete",
      {},
    );

    await act(async () => {
      signalWrite.resolve({
        signal_key: 'reading-evidence-v1:["epub:book-one:0",0,"word","opaque"]',
        query_type: "word",
        normalized_query: "opaque",
        sentence_index: 0,
        sentence_text: "The rule was opaque.",
        observed_at: "2026-08-10T01:00:00Z",
        metadata: { source_id: "epub:book-one:0" },
      });
    });
    await waitFor(() => expect(completeButton).toBeEnabled());

    await user.click(completeButton);
    await waitFor(() => {
      expect(apiAuthMocks.apiPost).toHaveBeenCalledWith(
        "/api/reading-review/sessions/42/complete",
        {},
      );
    });
  });

  it("opens the next due article review after completing the current one", async () => {
    const user = userEvent.setup();
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });
    readingApiMocks.getReadingBundle.mockImplementation(
      async (sourceId: string) => ({
        id: sourceId,
        title: sourceId === "epub:book-one:1" ? "Chapter Two" : "Chapter One",
        source_type: "epub",
        blocks: [],
        sentences: ["The rule was opaque."],
        metadata: {},
        study_highlights: [],
        unclear_sentences: [],
      }),
    );
    apiAuthMocks.apiGet.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/review/queue")) {
        return { count: 0, items: [] };
      }
      if (url.startsWith("/api/reading-review/queue")) {
        return {
          due_count: 2,
          total_count: 2,
          items: [
            {
              id: 12,
              unit_source_id: "epub:book-one:0",
              source_type: "epub",
              title: "Chapter One",
              due_at: "2026-08-10T00:00:00Z",
              enrolled_at: "2026-08-09T00:00:00Z",
              metadata: {},
            },
            {
              id: 13,
              unit_source_id: "epub:book-one:1",
              source_type: "epub",
              title: "Chapter Two",
              due_at: "2026-08-10T00:00:00Z",
              enrolled_at: "2026-08-09T00:00:00Z",
              metadata: {},
            },
          ],
        };
      }
      if (url.startsWith("/api/content-review/podcast/queue")) {
        return { due_count: 0, total_count: 0, items: [] };
      }
      return {};
    });

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={[
            "/reading?source_id=epub%3Abook-one%3A0&review_item_id=12&review_mode=content_review",
          ]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    await screen.findByRole("button", { name: /complete & next/i });
    await user.click(screen.getByRole("button", { name: /complete & next/i }));

    await waitFor(() => {
      expect(readingApiMocks.getReadingBundle).toHaveBeenCalledWith(
        "epub:book-one:1",
        { includeSentences: false },
        null,
      );
    });
    await waitFor(() => {
      expect(screen.getAllByText("Chapter Two").length).toBeGreaterThan(0);
    });
  });

  it("leaves directly while keeping the unfinished server session", async () => {
    const user = userEvent.setup();
    readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });
    readingApiMocks.getReadingBundle.mockResolvedValue({
      id: "epub:book-one:0",
      title: "Chapter One",
      source_type: "epub",
      blocks: [],
      sentences: ["The rule was opaque."],
      metadata: {},
      study_highlights: [],
      unclear_sentences: [],
    });

    render(
      <ToastProvider>
        <MemoryRouter
          initialEntries={[
            "/reading?source_id=epub%3Abook-one%3A0&review_item_id=12&review_mode=content_review",
          ]}
        >
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    await screen.findByRole("button", { name: /mark opaque/i });
    await user.click(screen.getByRole("button", { name: /mark opaque/i }));
    await within(getArticleReviewSidebar()).findByText("opaque");
    await waitFor(() => {
      expect(apiAuthMocks.apiPost).toHaveBeenCalledWith(
        "/api/reading-review/sessions/42/signals",
        expect.objectContaining({ query: "opaque" }),
      );
    });

    await user.click(screen.getByRole("button", { name: /^back$/i }));

    await waitFor(() => {
      expect(
        screen.queryByLabelText("Article review session"),
      ).not.toBeInTheDocument();
    });
    expect(screen.queryByText("Leave Article Review?")).not.toBeInTheDocument();
    expect(apiAuthMocks.apiPost).not.toHaveBeenCalledWith(
      "/api/reading-review/sessions/42/complete",
      expect.anything(),
    );
  });
});

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authService, contentProgressApi } from "@lumoralingo/api";
import {
  createReadingProgressBinding,
  readReadingProgressOutbox,
  writeReadingProgressOutbox,
  readReadingBookmark,
  readingBookmarkIdentity,
} from "@lumoralingo/shared";
import {
  ClientReadCache,
  CLIENT_CACHE_LIMITS,
  createCacheScope,
  createMemoryCacheStorage,
  readingCoreResource,
} from "@lumoralingo/shared/client-cache";
import type ReadingTracker from "../../utils/ReadingTracker";
import { getWebReadingProgressStorage } from "../../utils/webReadingProgressStorage";
import { ToastProvider } from "../ui";
import ReadingMode from "./ReadingMode";
import { webUsageActivity } from "../../telemetry/invitationActivity";

// This owner never substitutes loadReadingContent, progress storage or tracker work.
const cacheFixture = vi.hoisted(() => ({
  cache: null as unknown as ClientReadCache,
  trackers: [] as ReadingTracker[],
}));
const apiAuthMocks = vi.hoisted(() => ({
  authFetch: vi.fn(),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
}));
const readingApiMocks = vi.hoisted(() => ({
  getEpubCatalog: vi.fn(),
  getEpubUnitsWithStatus: vi.fn(),
}));
const highlightStateMocks = vi.hoisted(() => ({
  studyWordSet: new Set<string>(),
  studyPhraseSet: new Set<string>(),
  wordbookWordSet: new Set<string>(),
  wordbookPhraseSet: new Set<string>(),
  masteredWordSet: new Set<string>(),
  masteredPhraseSet: new Set<string>(),
}));
vi.mock("../../lib/webClientCache", () => ({
  getWebClientCache: () => cacheFixture.cache,
}));
vi.mock("../../api/auth", async (original) => ({
  ...(await original<typeof import("../../api/auth")>()),
  ...apiAuthMocks,
}));
vi.mock("../../api/client", () => ({
  apiPost: apiAuthMocks.apiPost,
  apiPut: apiAuthMocks.apiPut,
  getUnfamiliarItems: vi.fn(async () => ({ items: [] })),
  getVocabularyLookupLogs: vi.fn(async () => []),
}));
vi.mock("../../utils/readingContentAdapter", () => ({
  getReadingCatalog: readingApiMocks.getEpubCatalog,
  getReadingUnitsWithStatus: readingApiMocks.getEpubUnitsWithStatus,
}));
vi.mock("../../utils/ReadingTracker", async (original) => {
  const actual = await original<typeof import("../../utils/ReadingTracker")>();
  return {
    default: class extends actual.default {
      constructor(...args: ConstructorParameters<typeof actual.default>) {
        super(...args);
        cacheFixture.trackers.push(this);
      }
    },
  };
});
vi.mock("./ReaderView", async () => {
  const React = await vi.importActual<typeof import("react")>("react");
  return {
    default: function ReaderProbe({
      article,
      trackerRef,
      onInitialPositionReady,
      onNavigateToSource,
    }: {
      article: {
        id: string;
        metadata?: { resume_anchor?: unknown };
        studyWordSet?: Set<string>;
        highlightSet?: Set<string>;
      };
      trackerRef?: React.RefObject<ReadingTracker | null>;
      onInitialPositionReady?: (id: string) => void;
      onNavigateToSource?: (id: string) => void;
    }) {
      React.useEffect(() => {
        trackerRef?.current?.setAnchor({ kind: "sentence", index: 0 });
      }, [article.id, trackerRef]);
      React.useLayoutEffect(() => {
        onInitialPositionReady?.(article.id);
      }, [article.id, onInitialPositionReady]);
      return (
        <div>
          <div data-testid="reader-tracker-state">
            {trackerRef?.current?.getCurrentSourceId() || "missing"}
          </div>
          <div data-testid="resume-anchor">
            {JSON.stringify(article.metadata?.resume_anchor)}
          </div>
          <div data-testid="study-words">
            {Array.from(article.studyWordSet || [])
              .sort()
              .join(", ")}
          </div>
          <div data-testid="wordbook-highlights">
            {Array.from(article.highlightSet || [])
              .sort()
              .join(", ")}
          </div>
          {["one", "two", "three"].map((label, index) => (
            <button
              key={label}
              onClick={() => onNavigateToSource?.(`epub:book-one:${index}`)}
            >
              Navigate chapter {label}
            </button>
          ))}
        </div>
      );
    },
  };
});
vi.mock("../../context/GlobalContext", () => {
  const useSettingsContext = () => ({
    state: {
      settings: {
        activeWordbookWords: [],
        autoPronounce: false,
        collocationDisplayLevel: "core",
        readingWordWiseEnabled: false,
      },
    },
    actions: { updateSetting: vi.fn() },
  });
  return {
    useGlobalState: useSettingsContext,
    useOptionalGlobalState: useSettingsContext,
  };
});
vi.mock("../../context/PodcastContext", () => ({
  usePodcast: () => ({ currentEpisode: null }),
}));
vi.mock("../../hooks/useHighlightState", () => ({
  useHighlightState: () => highlightStateMocks,
}));
vi.mock("../../hooks/useReviewActivityTracker", () => ({
  useReviewActivityTracker: () => ({
    recordInteraction: vi.fn(),
    flush: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
  }),
}));
vi.mock("../../hooks/useWordExplainer", () => ({
  useWordExplainer: () => ({
    selectedWord: null,
    handleWordClick: vi.fn(),
    openLookup: vi.fn(),
    closeInspector: vi.fn(),
  }),
}));
vi.mock("@lumoralingo/shared", async (original) => ({
  ...(await original<typeof import("@lumoralingo/shared")>()),
  // Library artwork ownership is separate from this content/progress fixture.
  useReadingBookItem: () => undefined,
  useCollocationLoader: () => ({
    getCollocations: () => [],
    loadCollocations: vi.fn(),
    prefetchCollocations: vi.fn(),
  }),
}));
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
    _settings?: unknown,
    unitSourceId?: string,
  ) =>
    apiAuthMocks.apiPut(`/api/reading-review/sessions/${sessionId}/progress`, {
      progress: { sentence_index: index },
      ...(unitSourceId ? { unit_source_id: unitSourceId } : {}),
    }),
  completeReadingReviewSession: (sessionId: number | string) =>
    apiAuthMocks.apiPost(
      `/api/reading-review/sessions/${sessionId}/complete`,
      {},
    ),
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

beforeEach(() => {
  window.localStorage.clear();
  cacheFixture.trackers = [];
  cacheFixture.cache = new ClientReadCache(createMemoryCacheStorage());
  const scope = createCacheScope("https://reader.test", "account-a");
  cacheFixture.cache.setScope(scope);
  authService.setSessionScope(scope);
  apiAuthMocks.authFetch.mockReset();
  apiAuthMocks.apiPut.mockReset().mockResolvedValue({});
  apiAuthMocks.apiGet
    .mockReset()
    .mockResolvedValue({ due_count: 0, total_count: 0, items: [] });
  apiAuthMocks.apiPost.mockReset().mockImplementation(async (url) => {
    if (String(url).endsWith("/items/12/sessions"))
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
    return {};
  });
  readingApiMocks.getEpubCatalog.mockReset().mockResolvedValue({ items: [] });
  readingApiMocks.getEpubUnitsWithStatus
    .mockReset()
    .mockResolvedValue({ units: [] });
  highlightStateMocks.wordbookWordSet = new Set();
  HTMLElement.prototype.scrollTo = vi.fn();
  window.scrollTo = vi.fn();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe = vi.fn();
      disconnect = vi.fn();
      unobserve = vi.fn();
    },
  );
});
afterEach(() => {
  cleanup();
  cacheFixture.cache.dispose();
  authService.setSessionScope(null);
  vi.unstubAllGlobals();
});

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
    if (originalLocks) Object.defineProperty(navigator, "locks", originalLocks);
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
    expect(screen.getByTestId("resume-anchor")).toHaveTextContent('"index":1');
    expect(cacheFixture.trackers).toHaveLength(1);
    await cacheFixture.trackers[0].flushProgress();
    expect(apiAuthMocks.apiPut).not.toHaveBeenCalled();
  });

  it("bootstraps the real cache read after StrictMode lifetime replay", async () => {
    await seed();
    open(false, true);
    await ready();
    expect(screen.getByTestId("resume-anchor")).toHaveTextContent('"index":1');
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
    let offset = -CLIENT_CACHE_LIMITS.domains["reading-core"].displayMs + 1_000;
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
    expect(screen.getByTestId("resume-anchor")).toHaveTextContent('"index":1');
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

  it("does not reuse an earlier reader's activity readiness on an entry-error placeholder", async () => {
    await seed();
    open();
    await ready();
    await waitFor(() =>
      expect(webUsageActivity.stoppingPoint().learning).toBe(true),
    );
    const failedRead = vi
      .spyOn(getWebReadingProgressStorage(), "getItem")
      .mockImplementation(() => {
        throw new Error("required bookmark storage unavailable");
      });
    await userEvent.click(
      screen.getByRole("button", { name: "Navigate chapter one" }),
    );
    await screen.findByRole("button", { name: /try again/i });
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(webUsageActivity.stoppingPoint().learning).toBe(false);
    failedRead.mockRestore();
    await userEvent.click(screen.getByRole("button", { name: /try again/i }));
    await ready();
    await waitFor(() =>
      expect(webUsageActivity.stoppingPoint().learning).toBe(true),
    );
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
    expect(screen.getByTestId("resume-anchor")).toHaveTextContent('"index":1');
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
        path.includes("/reading/core?") ? Response.json(core()) : state.promise,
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
                ...live(0, outcome === "mismatched" ? nextRevision : revision),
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
    expect(screen.getByTestId("resume-anchor")).toHaveTextContent('"index":1');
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
    expect(screen.getByTestId("resume-anchor")).toHaveTextContent('"index":1');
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
    expect(screen.getByTestId("resume-anchor")).toHaveTextContent('"index":0');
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
    expect(screen.getByTestId("resume-anchor")).toHaveTextContent('"index":1');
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
          expect(screen.getByTestId("reader-tracker-state")).toHaveTextContent(
            "epub:book-one:1",
          ),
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
    expect(screen.getByTestId("resume-anchor")).toHaveTextContent('"index":0');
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

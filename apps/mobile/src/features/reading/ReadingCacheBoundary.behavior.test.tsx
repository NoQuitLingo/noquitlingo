import React, { useEffect, useState } from "react";
import { Pressable, Text } from "react-native";
import {
  act,
  cleanupAsync,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native/pure";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { authService, type ReviewWorkspaceEntry } from "@noquitlingo/api";
import {
  createClientReadQueryClient,
  setPlatformAdapter,
  createReadingProgressBinding,
  readingBookmarkIdentity,
  readingBookmarkKey,
  observeReadingBookmark,
  saveReadingBookmark,
  type ReadingBookmarkOwner,
} from "@noquitlingo/shared";
import {
  ClientReadCache,
  createCacheScope,
  createMemoryCacheStorage,
  readingCoreResource,
  type ReadingCore,
  type ReadingNavigationIntent,
} from "@noquitlingo/shared/client-cache";
import {
  ReadingCacheBoundary,
  type CachedMobileReader,
} from "./ReadingCacheBoundary";
import { ReadingLocalSaveNotice } from "./ReadingLocalSaveNotice";
import {
  ReadingNavigationFlowProvider,
  useReadingNavigationFlow,
} from "./ReadingNavigationFlow";

const fixture = vi.hoisted(() => ({
  cache: null as unknown as ClientReadCache,
  request: vi.fn(),
  put: vi.fn(),
  resolve: vi.fn(),
  replay: vi.fn(),
  activity: vi.fn(),
  preview: vi.fn(),
  mounted: vi.fn(),
  unmounted: vi.fn(),
  params: { id: "" },
}));
vi.mock("expo-router", () => ({
  useFocusEffect: vi.fn(),
  useGlobalSearchParams: () => fixture.params,
  useNavigation: () => ({ isFocused: () => true }),
}));
vi.mock("expo/fetch", () => ({
  fetch: () => {
    throw new Error("Unexpected native fetch in the boundary fixture");
  },
}));
vi.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => fixture.cache,
}));
vi.mock("../../lib/platform-init", () => ({
  getApiBaseUrl: () => "https://reader.test",
}));
vi.mock("@noquitlingo/api", async (original) => ({
  ...(await original<typeof import("@noquitlingo/api")>()),
  authFetch: fixture.request,
  contentProgressApi: {
    putProgress: fixture.put,
    postActivity: fixture.activity,
    resolveReadingProgress: fixture.resolve,
    replayReadingProgress: fixture.replay,
  },
}));
vi.mock("./native/NativeReadingRenderer", async () => {
  const { Text } = await import("react-native");
  return {
    NativeReadingRenderer: (props: {
      nodes: { text?: string; sentences?: string[] }[];
    }) => {
      fixture.preview(props);
      return (
        <Text testID="preview-body">
          {props.nodes
            .map((node) => node.text || node.sentences?.join(" ") || "")
            .join(" ")}
        </Text>
      );
    },
  };
});

const id = "epub:book@u8:0";
const nextId = "epub:book@u8:7";
const navigationToc = [
  { id: "current", title: "Current", source_id: id },
  { id: "next", title: "Next", source_id: nextId },
];
const revision = "a".repeat(64);
const scope = createCacheScope("https://reader.test", "account-a");
const pendingKey = `noquitlingo:content-progress-pending:v1:account-a:https%3A%2F%2Freader.test:epub:${encodeURIComponent(id)}`;
const core = (title = "Saved chapter", sourceId = id): ReadingCore => ({
  requested_source_id: sourceId,
  id: sourceId,
  source_type: "epub",
  core_revision: revision,
  title,
  full_text: "One. Two. Three.",
  sentence_count: 3,
  blocks: [
    {
      type: "paragraph",
      white_space: "normal",
      text: "One. Two. Three.",
      sentences: ["One.", "Two.", "Three."],
    },
  ],
  metadata: {
    filename: "book.epub",
    artifact_key: revision,
    toc: navigationToc,
  },
});
const state = (index = 1, sourceId = id) => ({
  requested_source_id: sourceId,
  id: sourceId,
  source_type: "epub",
  core_revision: revision,
  study_highlights: ["two"],
  unclear_sentences: [],
  metadata: { resume_anchor: { kind: "sentence", index } },
  reader_bootstrap: {
    schema_version: 1,
    navigation: { previous: null, next: null },
    lookup: { count: 0, capped: false },
    revisions: { core: revision, study: "content:1" },
  },
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const saved = new Map<string, string>();
const storage = {
  readReadingProgressKeys: () => [...saved.keys()],
  getItem: vi.fn(async (key: string) => saved.get(key) ?? null),
  setItem: vi.fn(async (key: string, value: string) => {
    saved.set(key, value);
  }),
  removeItem: vi.fn(async (key: string) => {
    saved.delete(key);
  }),
};
let queries: ReturnType<typeof createClientReadQueryClient>;
type RequestMock = Mock<
  (path: string, init?: RequestInit) => Promise<Response>
>;
let coreRequest: RequestMock;
let liveRequest: RequestMock;
let progressIndex: number;
let progressVersion: string;
const bookmarkOwner = (): ReadingBookmarkOwner => ({
  storage,
  binding: createReadingProgressBinding(
    scope,
    () => authService.getSessionScope() === scope,
  ),
  identity: readingBookmarkIdentity(core()),
  signal: new AbortController().signal,
});
const bookmarkKey = () =>
  readingBookmarkKey(bookmarkOwner().binding, bookmarkOwner().identity);
const bookmark = () => JSON.parse(saved.get(bookmarkKey())!);
async function navigate(index: number, reader = readyReader!) {
  await act(async () => {
    reader.tracker.claimProgressOwnership();
    reader.tracker.setProgressSuppressed(false);
    reader.tracker.onSentenceView(index);
  });
  await waitFor(() => expect(bookmark().anchor.index).toBe(index));
}
async function syncProgress() {
  await act(async () => {
    await readyReader!.tracker.flushProgress();
  });
}
let readyReader: CachedMobileReader | undefined;
function InteractiveReader({
  reader,
  onEntryReadyChange,
}: {
  reader: CachedMobileReader;
  onEntryReadyChange?: (ready: boolean) => void;
}) {
  readyReader = reader;
  // A saved iOS sentence can stage even an ordinary chapter open. The cover
  // tests keep control of this callback to simulate positioning separately.
  useEffect(() => {
    onEntryReadyChange?.(true);
  }, [onEntryReadyChange]);
  useEffect(() => {
    fixture.mounted();
    return () => {
      fixture.unmounted();
    };
  }, []);
  return (
    <>
      {reader.progressLocalFailure ? (
        <ReadingLocalSaveNotice onRetry={reader.retryProgress} />
      ) : null}
      <Text testID="interactive-reader">
        Position {reader.article?.metadata.resume_anchor?.index}
      </Text>
    </>
  );
}
function mount(trackingOwner: "reading" | "review" = "reading") {
  return render(
    <QueryClientProvider client={queries.client}>
      <ReadingCacheBoundary
        sourceId={id}
        trackingOwner={trackingOwner}
        includeCollocationBootstrap={false}
        onBack={vi.fn()}
      >
        {(reader, onEntryReadyChange) => (
          <InteractiveReader
            reader={reader}
            onEntryReadyChange={onEntryReadyChange}
          />
        )}
      </ReadingCacheBoundary>
    </QueryClientProvider>,
  );
}
let observedIntent: ReadingNavigationIntent | undefined;
function NavigationObserver() {
  const { handoff } = useReadingNavigationFlow();
  useEffect(() => {
    if (handoff) observedIntent = handoff.intent;
  }, [handoff]);
  return null;
}
function ForwardReader({
  reader,
  onEntryReadyChange,
  onReplace,
}: {
  reader: CachedMobileReader;
  onEntryReadyChange?: (ready: boolean) => void;
  onReplace: () => void;
}) {
  const { prepareChapterNavigation } = useReadingNavigationFlow();
  return (
    <>
      <Text testID="flow-chapter">{reader.article?.source_id}</Text>
      <Pressable
        accessible
        accessibilityRole="button"
        accessibilityLabel="Next chapter"
        onPress={() => {
          prepareChapterNavigation({
            targetSourceId: nextId,
            reader,
            tocItems: navigationToc,
            isReviewMode: false,
            isFocused: true,
            isSettled: true,
          });
          onReplace();
        }}
      />
      <InteractiveReader
        reader={reader}
        onEntryReadyChange={onEntryReadyChange}
      />
    </>
  );
}
function NavigationHost() {
  const [sourceId, setSourceId] = useState(id);
  return (
    <QueryClientProvider client={queries.client}>
      <ReadingNavigationFlowProvider>
        <NavigationObserver />
        <ReadingCacheBoundary
          key={sourceId}
          sourceId={sourceId}
          trackingOwner="reading"
          includeCollocationBootstrap={false}
          onBack={vi.fn()}
        >
          {(reader, onEntryReadyChange) => (
            <ForwardReader
              reader={reader}
              onEntryReadyChange={onEntryReadyChange}
              onReplace={() => {
                fixture.params = { id: nextId };
                setSourceId(nextId);
              }}
            />
          )}
        </ReadingCacheBoundary>
      </ReadingNavigationFlowProvider>
    </QueryClientProvider>
  );
}
async function seed() {
  await fixture.cache.read(
    readingCoreResource(fixture.request, {
      sourceId: id,
      locale: "en-US",
      includeSentences: false,
    }),
  );
}
beforeEach(async () => {
  vi.clearAllMocks();
  saved.clear();
  progressIndex = 1;
  progressVersion = "b".repeat(64);
  readyReader = undefined;
  observedIntent = undefined;
  fixture.params = { id };
  fixture.cache = new ClientReadCache(createMemoryCacheStorage());
  authService.setSessionScope(scope);
  fixture.cache.setScope(scope);
  vi.spyOn(authService, "getAccessToken").mockResolvedValue("test-token");
  vi.spyOn(authService, "authFetch").mockImplementation(fixture.request);
  queries = createClientReadQueryClient(fixture.cache);
  const requestedSource = (path: string) =>
    new URL(path, "https://reader.test").searchParams.get("source_id") ?? id;
  coreRequest = vi.fn(async (path) =>
    Response.json(core(undefined, requestedSource(path)), {
      headers: { ETag: 'W/"core"' },
    }),
  );
  liveRequest = vi.fn(async (path) =>
    Response.json(state(progressIndex, requestedSource(path))),
  );
  fixture.request.mockImplementation((path, init) =>
    path.includes("/reading/core?")
      ? coreRequest(path, init)
      : liveRequest(path, init),
  );
  fixture.put.mockImplementation(async (value) => {
    progressIndex = value.anchor.index;
    return { ...value, updated_at: null, is_completed: false };
  });
  fixture.resolve.mockImplementation(async (value) => ({
    ...value,
    requested_source_id: value.source_id,
    total: 3,
    document_revision: revision,
    content_version: revision,
    progress_version: progressVersion,
    progress: {
      source_type: "epub",
      source_id: value.source_id,
      anchor: { kind: "sentence", index: progressIndex },
      is_completed: false,
    },
  }));
  fixture.replay.mockImplementation(async (value) => {
    progressIndex = value.anchor.index;
    progressVersion = fixture.replay.mock.calls.length
      .toString(16)
      .padStart(64, "0");
    return {
      source_type: value.source_type,
      source_id: value.source_id,
      anchor: value.anchor,
      updated_at: null,
      progress_version: progressVersion,
      is_completed: value.is_completed ?? false,
    };
  });
  fixture.activity.mockResolvedValue({ ok: true });
  setPlatformAdapter({
    storage,
    visibility: { onVisibilityChange: () => () => {} },
  });
  await observeReadingBookmark(
    bookmarkOwner(),
    null,
    await fixture.resolve({
      source_type: "epub",
      source_id: id,
      anchor: { kind: "sentence", index: 0 },
    }),
  );
  fixture.resolve.mockClear();
});
afterEach(async () => {
  await cleanupAsync();
  queries.dispose();
  fixture.cache.dispose();
  authService.setSessionScope(null);
  vi.restoreAllMocks();
});

describe("Mobile Reading cache boundary with real read model and tracker", () => {
  it("annotates only the destination's existing demand across a chapter remount", async () => {
    const prefetch = vi.spyOn(fixture.cache, "prefetch");
    render(<NavigationHost />);
    await waitFor(() => expect(readyReader?.learningStateReady).toBe(true));
    expect(coreRequest).toHaveBeenCalledTimes(1);
    expect(coreRequest.mock.calls[0][0]).not.toContain("navigation_from_");
    expect(observedIntent).toBeUndefined();

    const nextCore = deferred<Response>();
    coreRequest.mockReturnValueOnce(nextCore.promise);
    await fireEvent.press(screen.getByRole("button", { name: "Next chapter" }));
    await waitFor(() => expect(coreRequest).toHaveBeenCalledTimes(2));
    expect(fixture.unmounted).toHaveBeenCalledTimes(1);
    const destinationRequest = new URL(
      coreRequest.mock.calls[1][0],
      "https://reader.test",
    );
    expect(destinationRequest.searchParams.get("source_id")).toBe(nextId);
    expect(
      destinationRequest.searchParams.get("navigation_from_source_id"),
    ).toBe(id);
    expect(
      destinationRequest.searchParams.get("navigation_from_revision"),
    ).toBe(revision);
    expect(coreRequest.mock.calls[1][1]?.signal?.aborted).toBe(false);
    await act(async () =>
      nextCore.resolve(Response.json(core("Next chapter", nextId))),
    );
    await waitFor(() =>
      expect(screen.getByTestId("flow-chapter").props.children).toBe(nextId),
    );
    expect(coreRequest).toHaveBeenCalledTimes(2);
    expect(prefetch).not.toHaveBeenCalled();
    expect(observedIntent).toBeDefined();
    expect(
      observedIntent?.take(nextId, new AbortController().signal),
    ).toBeUndefined();
    expect(
      liveRequest.mock.calls.every(
        ([path]) => !path.includes("navigation_from_"),
      ),
    ).toBe(true);
  });

  it.each(["disk", "query"])(
    "does not replay an unconsumed intent after a fresh %s hit",
    async (warm) => {
      if (warm === "disk") {
        await fixture.cache.read(
          readingCoreResource(fixture.request, {
            sourceId: nextId,
            locale: "en-US",
            includeSentences: false,
          }),
        );
      } else {
        const prepared = render(
          <QueryClientProvider client={queries.client}>
            <ReadingCacheBoundary
              sourceId={nextId}
              trackingOwner="reading"
              includeCollocationBootstrap={false}
              onBack={vi.fn()}
            >
              {(reader, onEntryReadyChange) => (
                <InteractiveReader
                  reader={reader}
                  onEntryReadyChange={onEntryReadyChange}
                />
              )}
            </ReadingCacheBoundary>
          </QueryClientProvider>,
        );
        await waitFor(() => expect(readyReader?.learningStateReady).toBe(true));
        await prepared.unmount();
      }
      readyReader = undefined;
      render(<NavigationHost />);
      await waitFor(() => expect(readyReader?.learningStateReady).toBe(true));
      const before = coreRequest.mock.calls.length;
      await fireEvent.press(
        screen.getByRole("button", { name: "Next chapter" }),
      );
      await waitFor(() =>
        expect(screen.getByTestId("flow-chapter").props.children).toBe(nextId),
      );
      expect(coreRequest).toHaveBeenCalledTimes(before);
      expect(observedIntent).toBeDefined();
      expect(
        observedIntent?.take(nextId, new AbortController().signal),
      ).toBeUndefined();
    },
  );
  it("keeps one loading indicator until the saved sentence is selected and positioned on resume", async () => {
    await seed();
    const selected = deferred<string | null>();
    storage.getItem.mockImplementation(async (key) =>
      key === bookmarkKey() ? selected.promise : (saved.get(key) ?? null),
    );
    let reportResumeReady: ((ready: boolean) => void) | undefined;
    render(
      <QueryClientProvider client={queries.client}>
        <ReadingCacheBoundary
          sourceId={id}
          trackingOwner="reading"
          isResumeEntry
          includeCollocationBootstrap={false}
          onBack={vi.fn()}
        >
          {(reader, onResumeReadyChange) => {
            reportResumeReady = onResumeReadyChange;
            return <InteractiveReader reader={reader} />;
          }}
        </ReadingCacheBoundary>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(storage.getItem).toHaveBeenCalledWith(bookmarkKey()),
    );
    expect(fixture.mounted).not.toHaveBeenCalled();
    const spinner = screen.getByLabelText("Loading book");
    expect(fixture.preview).not.toHaveBeenCalled();
    await act(async () => {
      selected.resolve(saved.get(bookmarkKey()) ?? null);
    });
    await waitFor(() => expect(fixture.mounted).toHaveBeenCalledOnce());
    expect(readyReader?.article?.metadata.resume_anchor.index).toBe(1);
    expect(screen.getByLabelText("Loading book")).toBe(spinner);
    expect(screen.queryByTestId("interactive-reader")).toBeNull();

    await act(async () => reportResumeReady!(true));
    expect(screen.getByText("Position 1")).toBeTruthy();
    expect(screen.queryByLabelText("Loading book")).toBeNull();
    expect(fixture.mounted).toHaveBeenCalledOnce();
    expect(fixture.preview).not.toHaveBeenCalled();
    storage.getItem.mockImplementation(async (key) => saved.get(key) ?? null);
  });

  it("keeps one cover through Review selection, chapter loading, and positioning", async () => {
    const live = deferred<Response>();
    liveRequest.mockReturnValueOnce(live.promise);
    let reportEntryReady: ((ready: boolean) => void) | undefined;
    const chapter = (reviewSelectionPending: boolean) => (
      <QueryClientProvider client={queries.client}>
        <ReadingCacheBoundary
          sourceId={id}
          trackingOwner="review"
          preserveReviewReader
          reviewSelectionPending={reviewSelectionPending}
          includeCollocationBootstrap={false}
          onBack={vi.fn()}
        >
          {(reader, onEntryReadyChange) => {
            reportEntryReady = onEntryReadyChange;
            return <InteractiveReader reader={reader} />;
          }}
        </ReadingCacheBoundary>
      </QueryClientProvider>
    );
    const rendered = render(chapter(true));
    await waitFor(() => expect(coreRequest).toHaveBeenCalledOnce());
    await waitFor(() => expect(liveRequest).toHaveBeenCalledOnce());
    const loading = screen.getByLabelText("Loading book");
    await act(async () => live.resolve(Response.json(state())));
    await waitFor(() => expect(queries.client.isFetching()).toBe(0));
    await rendered.rerender(chapter(true));
    expect(screen.getByLabelText("Loading book")).toBe(loading);
    expect(fixture.mounted).not.toHaveBeenCalled();

    await rendered.rerender(chapter(false));
    await waitFor(() => expect(fixture.mounted).toHaveBeenCalledOnce());
    expect(screen.getByLabelText("Loading book")).toBe(loading);
    expect(screen.queryByTestId("interactive-reader")).toBeNull();

    await act(async () => reportEntryReady!(true));
    expect(screen.getByTestId("interactive-reader")).toBeTruthy();
    expect(screen.queryByLabelText("Loading book")).toBeNull();
    expect(coreRequest).toHaveBeenCalledOnce();
    expect(liveRequest).toHaveBeenCalledOnce();
  });

  it.each([
    { retained: true, language: "en", allowed: true },
    { retained: false, language: "en", allowed: false },
    { retained: true, language: "fr", allowed: false },
  ])(
    "gates offline Review browsing without admitting progress (retained=$retained, language=$language)",
    async ({ retained, language, allowed }) => {
      const chapter = core();
      chapter.metadata.content_language = language;
      coreRequest.mockResolvedValueOnce(
        Response.json(chapter, {
          headers: {
            ...(retained && { "X-NoQuitLingo-Local-Retention": "v1" }),
            "X-NoQuitLingo-Content-Key": `chapter-core/${encodeURIComponent(id)}/core`,
            "X-NoQuitLingo-Content-Revision": revision,
            ETag: `"${revision}"`,
            "Cache-Control": "private, max-age=0",
          },
        }),
      );
      await seed();
      coreRequest.mockRejectedValue(new Error("offline"));
      liveRequest.mockRejectedValue(new Error("offline"));
      const entry: ReviewWorkspaceEntry = {
        id: "reading_target:one",
        task: {
          key: "reading_target:one",
          kind: "reading_target",
          item_id: "one",
          learning_language: "en",
          source_id: "book",
          unit_id: id,
          eligible: false,
          cycle: 0,
        },
        kind: "word",
        text: "two",
        context: "Two.",
        material_status: "canonical",
        sentence_index: 1,
        revision,
      };
      const view = (browseEntry: ReviewWorkspaceEntry) => (
        <QueryClientProvider client={queries.client}>
          <ReadingCacheBoundary
            sourceId={id}
            trackingOwner="review"
            preserveReviewReader
            browseEntry={browseEntry}
            includeCollocationBootstrap={false}
            onBack={vi.fn()}
          >
            {(reader, onEntryReadyChange) => (
              <InteractiveReader
                reader={reader}
                onEntryReadyChange={onEntryReadyChange}
              />
            )}
          </ReadingCacheBoundary>
        </QueryClientProvider>
      );
      const rendered = render(view(entry));
      if (!allowed) {
        await screen.findByTestId("mobile-reading-load-error");
        expect(fixture.mounted).not.toHaveBeenCalled();
        return;
      }
      await screen.findByTestId("interactive-reader");
      expect(readyReader?.stateReady).toBe(false);
      expect(readyReader?.learningStateReady).toBe(false);
      expect(fixture.resolve).not.toHaveBeenCalled();
      expect(fixture.replay).not.toHaveBeenCalled();
      for (const other of [
        { ...entry, revision: "b".repeat(64) },
        { ...entry, context: "Changed." },
        { ...entry, task: { ...entry.task, eligible: true } },
        { ...entry, task: { ...entry.task, unit_id: nextId } },
      ]) {
        await rendered.rerender(view(other));
        expect(screen.queryByTestId("interactive-reader")).toBeNull();
        expect(screen.getByTestId("mobile-reading-load-error")).toBeTruthy();
      }
      await rendered.rerender(view(entry));
      await screen.findByTestId("interactive-reader");
      liveRequest.mockResolvedValue(new Response(null, { status: 403 }));
      await act(async () => fixture.cache.refresh(["reading-core"]));
      await screen.findByTestId("mobile-reading-load-error");
      expect(screen.queryByTestId("interactive-reader")).toBeNull();
    },
  );

  it("promotes a preloaded Review chapter without exposing a second reader or reloading its state", async () => {
    let ready: ((visible: boolean) => void) | undefined;
    const chapter = (preloadOnly: boolean) => (
      <QueryClientProvider client={queries.client}>
        <ReadingCacheBoundary
          sourceId={id}
          trackingOwner="review"
          preserveReviewReader
          preloadOnly={preloadOnly}
          includeCollocationBootstrap={false}
          onBack={vi.fn()}
        >
          {(reader, reportReady) => {
            ready = reportReady;
            return <InteractiveReader reader={reader} />;
          }}
        </ReadingCacheBoundary>
      </QueryClientProvider>
    );
    const rendered = render(chapter(true));
    await waitFor(() => expect(liveRequest).toHaveBeenCalledOnce());
    await waitFor(() => expect(fixture.mounted).toHaveBeenCalledOnce());
    await act(async () => ready!(true));
    expect(screen.queryByLabelText("Loading book")).toBeNull();
    expect(screen.queryByTestId("interactive-reader")).toBeNull();
    await rendered.rerender(chapter(false));
    expect(screen.getByTestId("interactive-reader")).toBeTruthy();
    expect(fixture.mounted).toHaveBeenCalledOnce();
    expect(coreRequest).toHaveBeenCalledOnce();
    expect(liveRequest).toHaveBeenCalledOnce();
  });

  it("keeps the same reader and cursor through unrelated write failure, progress refresh and idle refresh", async () => {
    queries.dispose();
    fixture.cache.dispose();
    const base = createMemoryCacheStorage();
    const repair = deferred<void>();
    fixture.cache = new ClientReadCache({
      ...base,
      commit: async (...args) => {
        if (args[0].domain === "dictionary")
          throw new Error("optional storage failure");
        return base.commit(...args);
      },
      invalidate: async (...args) => {
        if (args[3] === "repair") await repair.promise;
        return base.invalidate(...args);
      },
    });
    fixture.cache.setScope(scope);
    queries = createClientReadQueryClient(fixture.cache);
    await mount();
    await screen.findByTestId("interactive-reader");
    await navigate(2);
    const tracker = readyReader!.tracker;
    await act(async () => {
      await fixture.cache.read({
        domain: "dictionary",
        representation: "synthetic-v1",
        id: "unrelated",
        validate: (value): value is string => typeof value === "string",
        fetch: async () => ({ status: "modified", data: "synthetic lookup" }),
      });
    });
    await waitFor(() =>
      expect(fixture.cache.canRestoreScope(scope)).toBe(false),
    );
    await syncProgress();
    await act(async () => {
      await fixture.cache.refresh(["user-state-preview", "statistics"]);
      await fixture.cache.refresh(["user-state-preview", "statistics"]);
    });
    expect(fixture.mounted).toHaveBeenCalledOnce();
    expect(fixture.unmounted).not.toHaveBeenCalled();
    expect(fixture.preview).not.toHaveBeenCalled();
    expect(readyReader!.tracker).toBe(tracker);
    expect(bookmark().anchor.index).toBe(2);
    expect(screen.queryByTestId("mobile-reading-loading-indicator")).toBeNull();
    await act(async () => {
      repair.resolve();
    });
    await waitFor(() =>
      expect(fixture.cache.canRestoreScope(scope)).toBe(true),
    );
    expect(fixture.mounted).toHaveBeenCalledOnce();
    expect(bookmark().anchor.index).toBe(2);
  });

  it("restores the durable cursor before live decorations and only saves genuine navigation", async () => {
    await seed();
    const live = deferred<Response>();
    liveRequest.mockReturnValueOnce(live.promise);
    await mount();
    await screen.findByTestId("interactive-reader");
    expect(readyReader?.article?.metadata.resume_anchor.index).toBe(1);
    expect(readyReader?.learningStateReady).toBe(false);
    expect(fixture.put).not.toHaveBeenCalled();
    expect(fixture.replay).not.toHaveBeenCalled();
    expect(fixture.activity).not.toHaveBeenCalled();
    await act(async () => {
      live.resolve(Response.json(state()));
    });
    await screen.findByTestId("interactive-reader");
    expect(readyReader?.article?.metadata.resume_anchor.index).toBe(1);
    await waitFor(() =>
      expect(readyReader?.article?.studyWordSet?.has("two")).toBe(true),
    );
    expect(fixture.mounted).toHaveBeenCalledTimes(1);
    expect(coreRequest).toHaveBeenCalledTimes(1);
    await act(async () => {
      readyReader!.tracker.onSentenceView(0, { immediate: true });
    });
    expect(fixture.put).not.toHaveBeenCalled();
    await navigate(2);
    await syncProgress();
    expect(fixture.put).not.toHaveBeenCalled();
    expect(fixture.replay.mock.calls[0][0].anchor.index).toBe(2);
  });
  it("refreshes live decorations without remounting or re-suppressing an active reader", async () => {
    liveRequest.mockResolvedValueOnce(Response.json(state(0)));
    await mount();
    await screen.findByTestId("interactive-reader");
    await navigate(2);
    await syncProgress();
    expect(fixture.replay).toHaveBeenCalledTimes(1);
    liveRequest.mockImplementation(async () => Response.json(state(2)));
    await act(async () => {
      await fixture.cache.refresh(["reading-core"]);
    });
    expect(fixture.mounted).toHaveBeenCalledTimes(1);
    await navigate(0);
    await syncProgress();
    expect(fixture.replay).toHaveBeenCalledTimes(2);
    expect(fixture.replay.mock.calls[1][0].anchor.index).toBe(0);
  });
  it("restores the latest dirty cursor after cache invalidation, not the earlier pending-store snapshot", async () => {
    await mount();
    await screen.findByTestId("interactive-reader");
    const old = readyReader!;
    await navigate(2, old);
    const replacement = deferred<Response>();
    coreRequest.mockReturnValueOnce(replacement.promise);
    await act(async () => {
      await fixture.cache.invalidate(["reading-core"]);
    });
    await waitFor(() =>
      expect(screen.queryByTestId("interactive-reader")).toBeNull(),
    );
    expect(bookmark().anchor.index).toBe(2);
    await act(async () => {
      replacement.resolve(Response.json(core()));
    });
    await screen.findByTestId("interactive-reader");
    expect(readyReader?.article?.metadata.resume_anchor.index).toBe(2);
    const writes = fixture.put.mock.calls.length;
    await act(async () => {
      readyReader!.tracker.onSentenceView(0, { immediate: true });
      old.tracker.onSentenceView(99, { immediate: true });
    });
    expect(fixture.put).toHaveBeenCalledTimes(writes);
  });

  it.each(["legacy", "bookmark"])(
    "automatically reconciles %s positions and opens without a chooser or waiting for decorations",
    async (kind) => {
      if (kind === "legacy") {
        saved.clear();
        saved.set(
          pendingKey,
          JSON.stringify({
            source_type: "epub",
            source_id: id,
            anchor: { kind: "sentence", index: 2 },
          }),
        );
      } else {
        await saveReadingBookmark(
          bookmarkOwner(),
          { kind: "sentence", index: 2 },
          null,
        );
      }
      await seed();
      const live = deferred<Response>();
      liveRequest.mockReturnValueOnce(live.promise);
      await mount();
      await screen.findByTestId("interactive-reader");
      expect(readyReader?.article?.metadata.resume_anchor.index).toBe(1);
      expect(screen.queryByTestId("reading-progress-conflict")).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Keep server position" }),
      ).toBeNull();
      expect(fixture.preview).not.toHaveBeenCalled();
      expect(fixture.mounted).toHaveBeenCalledOnce();
      expect(fixture.put).not.toHaveBeenCalled();
      expect(fixture.replay).not.toHaveBeenCalled();
      expect(saved.has(pendingKey)).toBe(false);
      expect(bookmark().alternatives).toBeUndefined();
      await act(async () => {
        live.resolve(Response.json(state(2)));
      });
      expect(readyReader?.article?.metadata.resume_anchor.index).toBe(1);
      expect(fixture.mounted).toHaveBeenCalledOnce();
    },
  );
  it("keeps available reading interactive and quiet on a transient live-state failure", async () => {
    await seed();
    liveRequest.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await mount();
    await screen.findByTestId("interactive-reader");
    expect(readyReader?.article?.metadata.resume_anchor.index).toBe(1);
    expect(readyReader?.progressLocalFailure).toBe(false);
    expect(screen.queryByLabelText("Try loading book again")).toBeNull();
    expect(fixture.put).not.toHaveBeenCalled();
  });
  it("shows direct local recovery without adopting an unrelated live cursor when storage fails", async () => {
    await seed();
    storage.getItem.mockRejectedValueOnce(new Error("storage unavailable"));
    await mount();
    await screen.findByTestId("interactive-reader");
    expect(readyReader?.progressLocalFailure).toBe(true);
    expect(readyReader?.article?.metadata.resume_anchor).toBeUndefined();
    expect(bookmark().anchor.index).toBe(1);
    expect(fixture.put).not.toHaveBeenCalled();
    await fireEvent.press(
      await screen.findByRole("button", { name: "Try again" }),
    );
    await waitFor(() => expect(readyReader?.progressLocalFailure).toBe(false));
  });
  it("removes cached text after denial", async () => {
    await seed();
    liveRequest.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await mount();
    await screen.findByTestId("mobile-reading-load-error");
    expect(screen.queryByTestId("preview-body")).toBeNull();
    expect(fixture.mounted).not.toHaveBeenCalled();
    expect(liveRequest).toHaveBeenCalledTimes(1);
  });

  it.each([401, 403])(
    "a progress-write HTTP %s also retires protected content without deleting pending progress",
    async (status) => {
      await mount();
      await screen.findByTestId("interactive-reader");
      fixture.replay.mockRejectedValueOnce({ status });
      await navigate(2);
      await syncProgress();
      await screen.findByTestId("mobile-reading-load-error");
      expect(screen.queryByTestId("interactive-reader")).toBeNull();
      expect(screen.queryByTestId("preview-body")).toBeNull();
      expect(JSON.parse(saved.get(pendingKey)!).anchor.index).toBe(2);
      expect(bookmark().anchor.index).toBe(2);
      expect(fixture.replay).toHaveBeenCalledTimes(1);
      expect(fixture.put).not.toHaveBeenCalled();
    },
  );

  it("retains dirty local progress without another HTTP write when permission is revoked during reading", async () => {
    await mount();
    await screen.findByTestId("interactive-reader");
    const reader = readyReader!;
    await navigate(2, reader);
    liveRequest.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await act(async () => {
      await fixture.cache.refresh(["reading-core"]);
    });
    await screen.findByTestId("mobile-reading-load-error");
    expect(screen.queryByTestId("interactive-reader")).toBeNull();
    expect(screen.queryByTestId("preview-body")).toBeNull();
    expect(bookmark().anchor.index).toBe(2);
    expect(fixture.put).not.toHaveBeenCalled();
    await act(async () => {
      reader.tracker.onSentenceView(99, { immediate: true });
    });
    expect(fixture.put).not.toHaveBeenCalled();
  });
  it("does not revive an obsolete writer when permission is restored for the same content", async () => {
    await mount();
    await screen.findByTestId("interactive-reader");
    const old = readyReader!;
    liveRequest.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await act(async () => {
      await fixture.cache.refresh(["reading-core"]);
    });
    const retry = await screen.findByLabelText("Try loading book again");
    await fireEvent.press(retry);
    await screen.findByTestId("interactive-reader");
    await act(async () => {
      old.tracker.setProgressSuppressed(false);
      old.tracker.onSentenceView(99, { immediate: true });
    });
    expect(fixture.put).not.toHaveBeenCalled();
    await navigate(2);
    await syncProgress();
    expect(fixture.replay).toHaveBeenCalledTimes(1);
    expect(fixture.replay.mock.calls[0][0].anchor.index).toBe(2);
  });

  it("unmounts the entire old interactive reader on account switch and saves its last cursor under A", async () => {
    await mount();
    await screen.findByTestId("interactive-reader");
    const old = readyReader!;
    await navigate(2, old);
    const b = createCacheScope("https://reader.test", "account-b");
    const held = deferred<Response>();
    coreRequest.mockReturnValueOnce(held.promise);
    await act(async () => {
      authService.setSessionScope(b);
      fixture.cache.setScope(b);
    });
    await waitFor(() =>
      expect(screen.queryByTestId("interactive-reader")).toBeNull(),
    );
    expect(fixture.unmounted).toHaveBeenCalledTimes(1);
    expect(bookmark().anchor.index).toBe(2);
    expect(fixture.put).not.toHaveBeenCalled();
    await act(async () => {
      old.tracker.onSentenceView(99, { immediate: true });
      held.resolve(Response.json(core("B chapter")));
    });
    await screen.findByTestId("interactive-reader");
    expect(readyReader?.article?.title).toBe("B chapter");
    expect(readyReader?.article?.metadata.resume_anchor.index).toBe(1);
    expect(fixture.put).not.toHaveBeenCalled();
  });
  it("never replays normal Reading pending progress when opening a review", async () => {
    saved.set(
      pendingKey,
      JSON.stringify({
        source_type: "epub",
        source_id: id,
        anchor: { kind: "sentence", index: 2 },
      }),
    );
    await mount("review");
    await screen.findByTestId("interactive-reader");
    await act(async () => {
      readyReader!.tracker.onSentenceView(0, { immediate: true });
    });
    expect(fixture.put).not.toHaveBeenCalled();
    expect(saved.has(pendingKey)).toBe(true);
  });
});

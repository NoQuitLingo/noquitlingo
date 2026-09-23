import React, { useEffect } from "react";
import { Text } from "react-native";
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
import { authService } from "@lumoralingo/api";
import {
  createClientReadQueryClient,
  setPlatformAdapter,
  createReadingProgressBinding,
  readingBookmarkIdentity,
  readingBookmarkKey,
  observeReadingBookmark,
  saveReadingBookmark,
  type ReadingBookmarkOwner,
} from "@lumoralingo/shared";
import {
  ClientReadCache,
  createCacheScope,
  createMemoryCacheStorage,
  readingCoreResource,
  type ReadingCore,
} from "@lumoralingo/shared/client-cache";
import {
  ReadingCacheBoundary,
  type CachedMobileReader,
} from "./ReadingCacheBoundary";
import { ReadingLocalSaveNotice } from "./ReadingLocalSaveNotice";
import { ReadingNextChapterPrefetch } from "./ReadingNextChapterPrefetch";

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
}));
vi.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => fixture.cache,
}));
vi.mock("../../lib/platform-init", () => ({
  getApiBaseUrl: () => "https://reader.test",
}));
vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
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
const revision = "a".repeat(64);
const scope = createCacheScope("https://reader.test", "account-a");
const pendingKey = `lumoralingo:content-progress-pending:v1:account-a:https%3A%2F%2Freader.test:epub:${encodeURIComponent(id)}`;
const core = (title = "Saved chapter"): ReadingCore => ({
  requested_source_id: id,
  id,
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
  metadata: { filename: "book.epub", artifact_key: revision },
});
const state = (index = 1) => ({
  requested_source_id: id,
  id,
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
function InteractiveReader({ reader }: { reader: CachedMobileReader }) {
  readyReader = reader;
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
        {(reader) => <InteractiveReader reader={reader} />}
      </ReadingCacheBoundary>
    </QueryClientProvider>,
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
  fixture.cache = new ClientReadCache(createMemoryCacheStorage());
  authService.setSessionScope(scope);
  fixture.cache.setScope(scope);
  vi.spyOn(authService, "getAccessToken").mockResolvedValue("test-token");
  queries = createClientReadQueryClient(fixture.cache);
  coreRequest = vi.fn(async () =>
    Response.json(core(), { headers: { ETag: 'W/"core"' } }),
  );
  liveRequest = vi.fn(async () => Response.json(state(progressIndex)));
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
  it("does not publish a temporary reader while the durable entry bookmark is pending", async () => {
    await seed();
    const selected = deferred<string | null>();
    storage.getItem.mockImplementation(async (key) =>
      key === bookmarkKey() ? selected.promise : (saved.get(key) ?? null),
    );
    await mount();
    await waitFor(() =>
      expect(storage.getItem).toHaveBeenCalledWith(bookmarkKey()),
    );
    expect(screen.queryByTestId("interactive-reader")).toBeNull();
    expect(screen.getByTestId("mobile-reading-loading-indicator")).toBeTruthy();
    expect(fixture.preview).not.toHaveBeenCalled();
    await act(async () => {
      selected.resolve(saved.get(bookmarkKey()) ?? null);
    });
    await screen.findByTestId("interactive-reader");
    expect(readyReader?.article?.metadata.resume_anchor.index).toBe(1);
    expect(fixture.mounted).toHaveBeenCalledOnce();
    expect(fixture.preview).not.toHaveBeenCalled();
    storage.getItem.mockImplementation(async (key) => saved.get(key) ?? null);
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
    const prefetch = render(
      <QueryClientProvider client={queries.client}>
        <ReadingNextChapterPrefetch sourceId={id} active />
      </QueryClientProvider>,
    );
    await waitFor(
      () =>
        expect(
          queries.client.getQueryCache().find({
            queryKey: ["reading-core"],
            exact: false,
          })?.state.status,
        ).toBe("success"),
      { timeout: 3000 },
    );
    expect(liveRequest).not.toHaveBeenCalled();
    expect(fixture.resolve).not.toHaveBeenCalled();
    expect(fixture.mounted).not.toHaveBeenCalled();
    expect(fixture.activity).not.toHaveBeenCalled();
    await prefetch.unmount();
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

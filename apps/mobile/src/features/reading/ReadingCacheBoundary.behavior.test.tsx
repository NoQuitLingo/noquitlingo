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
} from "@lumoralingo/shared";
import {
  ClientReadCache,
  createCacheScope,
  createMemoryCacheStorage,
  readingCoreResource,
} from "@lumoralingo/shared/client-cache";
import {
  ReadingCacheBoundary,
  type CachedMobileReader,
} from "./ReadingCacheBoundary";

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
const core = (title = "Saved chapter") => ({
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
    <Text testID="interactive-reader">
      Position {reader.article?.metadata.resume_anchor?.index}
    </Text>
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
beforeEach(() => {
  vi.clearAllMocks();
  saved.clear();
  progressIndex = 1;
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
    total: 100,
    content_version: revision,
    progress_version: "b".repeat(64),
    progress: {
      source_type: "epub",
      source_id: value.source_id,
      anchor: { kind: "sentence", index: progressIndex },
      is_completed: false,
    },
  }));
  fixture.replay.mockImplementation(async (value) => {
    progressIndex = value.anchor.index;
    return {
      source_type: value.source_type,
      source_id: value.source_id,
      anchor: value.anchor,
      updated_at: null,
    };
  });
  fixture.activity.mockResolvedValue({ ok: true });
  setPlatformAdapter({
    storage,
    visibility: { onVisibilityChange: () => () => {} },
  });
});
afterEach(async () => {
  await cleanupAsync();
  queries.dispose();
  fixture.cache.dispose();
  authService.setSessionScope(null);
  vi.restoreAllMocks();
});

describe("Mobile Reading cache boundary with real read model and tracker", () => {
  it("displays cached text without interactive owners, then mounts once at the confirmed cursor", async () => {
    await seed();
    const live = deferred<Response>();
    liveRequest.mockReturnValueOnce(live.promise);
    await mount();
    expect(
      await screen.findByTestId("mobile-reading-cached-preview"),
    ).toBeTruthy();
    expect(screen.getByTestId("preview-body").props.children).toContain("One.");
    expect(screen.queryByTestId("interactive-reader")).toBeNull();
    expect(fixture.mounted).not.toHaveBeenCalled();
    expect(fixture.put).not.toHaveBeenCalled();
    expect(fixture.activity).not.toHaveBeenCalled();
    expect(fixture.preview.mock.calls.at(-1)![0]).not.toHaveProperty(
      "onVisibleSentenceChange",
    );
    await act(async () => {
      live.resolve(Response.json(state()));
    });
    await screen.findByTestId("interactive-reader");
    expect(readyReader?.article?.metadata.resume_anchor.index).toBe(1);
    expect(readyReader?.article?.studyWordSet?.has("two")).toBe(true);
    expect(fixture.mounted).toHaveBeenCalledTimes(1);
    expect(coreRequest).toHaveBeenCalledTimes(1);
    await act(async () => {
      readyReader!.tracker.onSentenceView(0, { immediate: true });
    });
    expect(fixture.put).not.toHaveBeenCalled();
    await act(async () => {
      readyReader!.tracker.setProgressSuppressed(false);
      readyReader!.tracker.onSentenceView(2, { immediate: true });
    });
    await waitFor(() => expect(fixture.put).toHaveBeenCalledTimes(1));
    expect(fixture.put.mock.calls[0][0].anchor.index).toBe(2);
  });
  it("refreshes live decorations without remounting or re-suppressing an active reader", async () => {
    liveRequest.mockResolvedValueOnce(Response.json(state(0)));
    await mount();
    await screen.findByTestId("interactive-reader");
    await act(async () => {
      readyReader!.tracker.onSentenceView(2, { immediate: true });
    });
    await waitFor(() => expect(fixture.put).toHaveBeenCalledTimes(1));
    liveRequest.mockImplementation(async () => Response.json(state(2)));
    await act(async () => {
      await readyReader!.refetch();
    });
    expect(fixture.mounted).toHaveBeenCalledTimes(1);
    await act(async () => {
      readyReader!.tracker.onSentenceView(0, { immediate: true });
    });
    await waitFor(() => expect(fixture.put).toHaveBeenCalledTimes(2));
    expect(fixture.put.mock.calls[1][0].anchor.index).toBe(0);
  });
  it("restores the latest dirty cursor after cache invalidation, not the earlier pending-store snapshot", async () => {
    progressIndex = 0;
    await mount();
    await screen.findByTestId("interactive-reader");
    const old = readyReader!;
    await act(async () => {
      old.tracker.onSentenceView(2);
    });
    const replacement = deferred<Response>();
    coreRequest.mockReturnValueOnce(replacement.promise);
    await act(async () => {
      await fixture.cache.invalidate(["reading-core"]);
    });
    await waitFor(() =>
      expect(screen.queryByTestId("interactive-reader")).toBeNull(),
    );
    await waitFor(() =>
      expect(JSON.parse(saved.get(pendingKey)!).anchor.index).toBe(2),
    );
    await act(async () => {
      replacement.resolve(Response.json(core()));
    });
    await fireEvent.press(
      await screen.findByRole("button", {
        name: "Use device position: sentence 3",
      }),
    );
    await screen.findByTestId("interactive-reader");
    expect(readyReader?.article?.metadata.resume_anchor.index).toBe(2);
    const writes = fixture.put.mock.calls.length;
    await act(async () => {
      readyReader!.tracker.onSentenceView(0, { immediate: true });
      old.tracker.onSentenceView(99, { immediate: true });
    });
    expect(fixture.put).toHaveBeenCalledTimes(writes);
  });

  it.each([
    { choice: "Use device position: sentence 3", index: 2, replays: 1 },
    { choice: "Keep server position", index: 1, replays: 0 },
  ])(
    "waits for the post-decision live cursor after $choice",
    async ({ choice, index, replays }) => {
      saved.set(
        pendingKey,
        JSON.stringify({
          source_type: "epub",
          source_id: id,
          anchor: { kind: "sentence", index: 2 },
        }),
      );
      await seed();
      const live = deferred<Response>();
      liveRequest.mockReturnValueOnce(live.promise);
      await mount();
      await screen.findByTestId("mobile-reading-cached-preview");
      expect(fixture.put).not.toHaveBeenCalled();
      expect(fixture.replay).not.toHaveBeenCalled();
      await fireEvent.press(
        await screen.findByRole("button", { name: choice }),
      );
      await waitFor(() => expect(liveRequest).toHaveBeenCalledTimes(1));
      expect(fixture.replay).toHaveBeenCalledTimes(replays);
      expect(saved.has(pendingKey)).toBe(false);
      expect(screen.queryByTestId("interactive-reader")).toBeNull();
      await act(async () => {
        live.resolve(Response.json(state(index)));
      });
      await screen.findByTestId("interactive-reader");
      expect(readyReader?.article?.metadata.resume_anchor.index).toBe(index);
      expect(fixture.put).not.toHaveBeenCalled();
      if (replays) expect(fixture.replay.mock.calls[0][0].anchor.index).toBe(2);
    },
  );
  it("retains read-only text on live failure and offers a working retry", async () => {
    await seed();
    liveRequest.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await mount();
    const retry = await screen.findByLabelText("Try loading book again");
    expect(screen.getByTestId("preview-body")).toBeTruthy();
    expect(screen.queryByTestId("interactive-reader")).toBeNull();
    expect(fixture.put).not.toHaveBeenCalled();
    await fireEvent.press(retry);
    await screen.findByTestId("interactive-reader");
    expect(liveRequest).toHaveBeenCalledTimes(2);
  });
  it("does not turn a failed local pending-store read into permission to start at a server cursor", async () => {
    await seed();
    storage.getItem.mockRejectedValueOnce(new Error("storage unavailable"));
    await mount();
    await screen.findByLabelText("Try loading book again");
    expect(screen.getByTestId("preview-body")).toBeTruthy();
    expect(screen.queryByTestId("interactive-reader")).toBeNull();
    expect(fixture.put).not.toHaveBeenCalled();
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
      fixture.put.mockRejectedValueOnce({ status });
      await act(async () => {
        readyReader!.tracker.setProgressSuppressed(false);
        readyReader!.tracker.onSentenceView(2, { immediate: true });
      });
      await screen.findByTestId("mobile-reading-load-error");
      expect(screen.queryByTestId("interactive-reader")).toBeNull();
      expect(screen.queryByTestId("preview-body")).toBeNull();
      expect(JSON.parse(saved.get(pendingKey)!).anchor.index).toBe(2);
      expect(fixture.put).toHaveBeenCalledTimes(1);
    },
  );

  it("retains dirty local progress without another HTTP write when permission is revoked during reading", async () => {
    await mount();
    await screen.findByTestId("interactive-reader");
    const reader = readyReader!;
    await act(async () => {
      reader.tracker.setProgressSuppressed(false);
      reader.tracker.onSentenceView(2);
    });
    liveRequest.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await act(async () => {
      await reader.refetch();
    });
    await screen.findByTestId("mobile-reading-load-error");
    expect(screen.queryByTestId("interactive-reader")).toBeNull();
    expect(screen.queryByTestId("preview-body")).toBeNull();
    await waitFor(() =>
      expect(JSON.parse(saved.get(pendingKey)!).anchor.index).toBe(2),
    );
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
      await old.refetch();
    });
    const retry = await screen.findByLabelText("Try loading book again");
    await fireEvent.press(retry);
    await screen.findByTestId("interactive-reader");
    await act(async () => {
      old.tracker.setProgressSuppressed(false);
      old.tracker.onSentenceView(99, { immediate: true });
    });
    expect(fixture.put).not.toHaveBeenCalled();
    await act(async () => {
      readyReader!.tracker.setProgressSuppressed(false);
      readyReader!.tracker.onSentenceView(2, { immediate: true });
    });
    await waitFor(() => expect(fixture.put).toHaveBeenCalledTimes(1));
    expect(fixture.put.mock.calls[0][0].anchor.index).toBe(2);
  });

  it("unmounts the entire old interactive reader on account switch and saves its last cursor under A", async () => {
    await mount();
    await screen.findByTestId("interactive-reader");
    const old = readyReader!;
    await act(async () => {
      old.tracker.setProgressSuppressed(false);
      old.tracker.onSentenceView(2);
    });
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
    await waitFor(() =>
      expect(JSON.parse(saved.get(pendingKey)!).anchor.index).toBe(2),
    );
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

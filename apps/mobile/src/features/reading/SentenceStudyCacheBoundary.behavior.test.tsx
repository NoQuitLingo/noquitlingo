import React, { useEffect } from "react";
import { Text, TouchableOpacity, View } from "react-native";
import {
  act,
  cleanupAsync,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native/pure";
import { focusManager, QueryClientProvider } from "@tanstack/react-query";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { apiGet, authService, publishApiMutation } from "@noquitlingo/api";
import { createHookLocalDataFixture } from "../../../../../packages/shared/src/hooks/testing/localDataFixture";
import { registerLearning } from "../../../../../packages/shared/src/localData/features/learning";
import {
  createClientReadQueryClient,
  createReadingProgressBinding,
  readReadingProgressOutbox,
  setPlatformAdapter,
  useSentenceStudy,
  type SentenceStudyReadyContent,
  type ReadingProgressBinding,
} from "@noquitlingo/shared";
import {
  ClientReadCache,
  createCacheScope,
  createMemoryCacheStorage,
  readingCoreResource,
} from "@noquitlingo/shared/client-cache";
import { SentenceStudyCacheBoundary } from "./SentenceStudyCacheBoundary";
import { SentenceStudyCompletedView } from "./SentenceStudyCompletedView";

const fixture = vi.hoisted(() => ({
  cache: null as unknown as ClientReadCache,
  request: vi.fn(),
  put: vi.fn(),
  resolve: vi.fn(),
  replay: vi.fn(),
  activity: vi.fn(),
  record: vi.fn(),
  highlights: vi.fn(),
  mounted: vi.fn(),
  unmounted: vi.fn(),
  preview: vi.fn(),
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
  apiGet: vi.fn(async () => ({ items: [] })),
  apiPost: vi.fn(async () => ({})),
  contentProgressApi: {
    putProgress: fixture.put,
    postActivity: fixture.activity,
    resolveReadingProgress: fixture.resolve,
    replayReadingProgress: fixture.replay,
  },
  sentenceStudyApi: {
    recordLearning: fixture.record,
    getStudyHighlights: fixture.highlights,
    detectCollocations: vi.fn(async () => ({ collocations: [] })),
    recordReviewEvidence: vi.fn(async () => ({})),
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
const id = "epub:book@u8:0",
  revision = "a".repeat(64);
const scope = createCacheScope("https://reader.test", "account-a");
const pendingKey = `noquitlingo:content-progress-pending:v1:account-a:https%3A%2F%2Freader.test:epub:${encodeURIComponent(id)}`;
const core = (canonical = id, version = revision) => ({
  requested_source_id: id,
  id: canonical,
  source_type: "epub",
  core_revision: version,
  title: "Saved study",
  full_text: "One. Two. Three.",
  sentence_count: 3,
  blocks: [
    {
      type: "paragraph",
      text: "One. Two. Three.",
      sentences: ["One.", "Two.", "Three."],
    },
  ],
  sentences: ["One.", "Two.", "Three."].map((text, index) => ({ text, index })),
  metadata: {
    artifact_key: version,
    content_language: "en",
    capabilities: { supports_sentence_study: true },
  },
});
const state = (canonical = id, version = revision) => ({
  requested_source_id: id,
  id: canonical,
  source_type: "epub",
  core_revision: version,
  study_highlights: [],
  unclear_sentences: [],
  metadata: { resume_anchor: { kind: "sentence", index: 1 } },
  reader_bootstrap: {
    schema_version: 1,
    navigation: { previous: null, next: null },
    lookup: { count: 0, capped: false },
    revisions: { core: version, study: "content:1" },
  },
});
const progress = (canonical = id) => ({
  source_id: canonical,
  learning_language: "en",
  studied_count: 1,
  clear_count: 1,
  unclear_count: 0,
  current_index: 1,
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
let coreRequest: RequestMock,
  liveRequest: RequestMock,
  countersRequest: RequestMock;
let study: ReturnType<typeof useSentenceStudy>;
function InteractiveStudy({
  content,
  binding,
  deny,
}: {
  content: SentenceStudyReadyContent;
  binding: ReadingProgressBinding;
  deny: (status: 401 | 403 | 404) => void;
}) {
  study = useSentenceStudy(content, { binding, onPermissionDenied: deny });
  useEffect(() => {
    fixture.mounted(content.core.id);
    return () => {
      fixture.unmounted();
    };
  }, []);
  return (
    <View>
      <Text testID="interactive-study">
        {study.view}:{study.currentIndex}:{study.currentSentence?.text}:
        {study.progress.studied_count}
      </Text>
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel="Clear"
        onPress={() => {
          void study.handleClear();
        }}
      >
        <Text>Clear</Text>
      </TouchableOpacity>
      {study.view === "COMPLETED" && (
        <SentenceStudyCompletedView
          completion={study.completion}
          onRetry={() => {
            void study.retryCompletion();
          }}
          onFinish={vi.fn()}
        />
      )}
    </View>
  );
}
const mount = () =>
  render(
    <QueryClientProvider client={queries.client}>
      <SentenceStudyCacheBoundary sourceId={id} onBack={vi.fn()}>
        {(content, binding, deny) => (
          <InteractiveStudy content={content} binding={binding} deny={deny} />
        )}
      </SentenceStudyCacheBoundary>
    </QueryClientProvider>,
  );
const seed = () =>
  fixture.cache.read(
    readingCoreResource(fixture.request, {
      sourceId: id,
      locale: "en-US",
      includeSentences: true,
    }),
  );
beforeEach(() => {
  vi.clearAllMocks();
  saved.clear();
  fixture.cache = new ClientReadCache(createMemoryCacheStorage(), {
    now: () => Date.now(),
  });
  authService.setSessionScope(scope);
  fixture.cache.setScope(scope);
  vi.spyOn(authService, "getAccessToken").mockResolvedValue("test-token");
  vi.spyOn(authService, "authFetch").mockImplementation(fixture.request);
  queries = createClientReadQueryClient(fixture.cache);
  coreRequest = vi.fn(async () => Response.json(core()));
  liveRequest = vi.fn(async () => Response.json(state()));
  countersRequest = vi.fn(async () => Response.json(progress()));
  fixture.request.mockImplementation((path: string, init: RequestInit) => {
    if (path.includes("/reading/core?")) return coreRequest(path, init);
    if (path.includes("/reading/state?")) return liveRequest(path, init);
    if (path.endsWith("/progress?learning_language=en"))
      return countersRequest(path, init);
    throw new Error(`Unexpected study request: ${path}`);
  });
  fixture.put.mockImplementation(async (value) => ({
    ...value,
    updated_at: null,
    is_completed: false,
  }));
  fixture.resolve.mockImplementation(async (value) => ({
    ...value,
    requested_source_id: value.source_id,
    total: 3,
    document_revision: revision,
    content_version: revision,
    progress_version: "b".repeat(64),
    progress: {
      source_type: "epub",
      source_id: value.source_id,
      anchor: { kind: "sentence", index: 1 },
      is_completed: false,
    },
  }));
  fixture.replay.mockImplementation(async (value) => ({
    source_type: value.source_type,
    source_id: value.source_id,
    anchor: value.anchor,
    updated_at: null,
  }));
  fixture.activity.mockResolvedValue({ status: "ok" });
  fixture.record.mockResolvedValue({ success: true });
  fixture.highlights.mockResolvedValue({
    source_id: id,
    learning_language: "en",
    word_clicks: [],
    phrase_clicks: [],
    unclear_sentences: [
      { sentence_index: 0, unclear_choice: "meaning", max_simplify_stage: 1 },
    ],
    studied_count: 3,
    clear_count: 2,
    is_complete: true,
  });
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
  vi.useRealTimers();
  focusManager.setFocused(undefined);
});
describe("Mobile Sentence Study cache with real read model and study owner", () => {
  it("immediately retries failed local study preparation without losing the saved position", async () => {
    const local = await createHookLocalDataFixture(fixture.cache);
    // This scenario owns foreground reads, not scheduled background recipes.
    vi.spyOn(local.runtime, "registerRecipe").mockReturnValue(() => {});
    const unregister = registerLearning(local.runtime);
    const prepare = vi
      .fn()
      .mockRejectedValueOnce(new Error("temporary preparation failure"))
      .mockResolvedValue({
        protocol_version: 3,
        domain: "study",
        learning_language: "en",
        target: id,
        content_revision: revision,
        basis: `sha256:${"b".repeat(64)}`,
        data: {
          source_type: "epub",
          sentence_total: 3,
          progress: { ...progress(), current_index: 2 },
        },
      });
    const get = vi.mocked(apiGet);
    const previous = get.getMockImplementation();
    get.mockImplementation(async (path) => {
      if (path.startsWith("/api/learning/local/prepare/study/"))
        return prepare();
      return previous!(path);
    });
    try {
      await mount();
      const retry = await screen.findByLabelText("Try loading book again");
      expect(prepare).toHaveBeenCalledOnce();
      await fireEvent.press(retry);
      await screen.findByTestId("interactive-study");
      expect(prepare).toHaveBeenCalledTimes(2);
      expect(coreRequest).toHaveBeenCalledOnce();
      expect(study.currentIndex).toBe(1);
      expect(study.progress.studied_count).toBe(1);
      expect(fixture.record).not.toHaveBeenCalled();
    } finally {
      await cleanupAsync();
      get.mockImplementation(previous!);
      unregister();
      local.dispose();
    }
  });

  it("keeps completion separate from a failed summary and retries without resending saved answers", async () => {
    fixture.highlights.mockRejectedValueOnce({ status: 503 });
    await mount();
    await screen.findByTestId("interactive-study");
    expect(study.view).toBe("STUDYING");
    await act(async () => {
      expect(await study.handleClear()).toBe(true);
    });
    await act(async () => {
      expect(await study.handleClear()).toBe(true);
    });
    await waitFor(() => expect(study.completion.status).toBe("error"));
    expect(study.view).toBe("COMPLETED");
    expect(screen.queryByTestId("study-summary-clear-count")).toBeNull();
    expect(screen.queryByTestId("study-summary-unclear-count")).toBeNull();
    expect(
      screen.getByText(
        "The study summary couldn't be loaded. Please try again.",
      ),
    ).toBeTruthy();
    const held = deferred<unknown>();
    fixture.highlights.mockReturnValueOnce(held.promise);
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(study.completion.status).toBe("loading"));
    expect(screen.queryByTestId("study-summary-clear-count")).toBeNull();
    await act(async () => {
      held.resolve({
        source_id: id,
        learning_language: "en",
        word_clicks: [],
        phrase_clicks: [],
        unclear_sentences: [
          { sentence_index: 0, unclear_choice: null, max_simplify_stage: 0 },
        ],
        studied_count: 3,
        clear_count: 2,
        is_complete: true,
      });
    });
    await waitFor(() =>
      expect(
        screen.getByTestId("study-summary-clear-count").props.children,
      ).toBe("2"),
    );
    expect(
      screen.getByTestId("study-summary-unclear-count").props.children,
    ).toBe("1");
    expect(fixture.record).toHaveBeenCalledTimes(2);
    expect(fixture.highlights).toHaveBeenCalledTimes(2);
    expect(study.view).toBe("COMPLETED");
  });

  it.each([401, 403, 404])(
    "withdraws completed content on summary denial %s without replaying answers",
    async (status) => {
      fixture.highlights.mockRejectedValueOnce({ status });
      await mount();
      await waitFor(() =>
        expect(screen.getByTestId("interactive-study")).toBeTruthy(),
      );
      await act(async () => {
        await study.handleClear();
      });
      await act(async () => {
        await study.handleClear();
      });
      await waitFor(() =>
        expect(screen.queryByTestId("interactive-study")).toBeNull(),
      );
      expect(screen.queryByTestId("study-summary-clear-count")).toBeNull();
      expect(fixture.record).toHaveBeenCalledTimes(2);
    },
  );

  it("keeps an admitted study owner past cache age and during a held content refresh", async () => {
    vi.useFakeTimers();
    await seed();
    await mount();
    const flush = async () => {
      await act(async () => {
        for (let i = 0; i < 40; i++) await vi.advanceTimersByTimeAsync(1);
      });
    };
    await flush();
    expect(screen.getByTestId("interactive-study")).toBeTruthy();
    const held = deferred<Response>();
    coreRequest.mockReturnValueOnce(held.promise);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(7 * 24 * 60 * 60 * 1000 + 1);
    });
    expect(screen.getByTestId("interactive-study")).toBeTruthy();
    expect(screen.queryByTestId("preview-body")).toBeNull();
    expect(saved.has(pendingKey)).toBe(false);
    expect(study.currentIndex).toBe(1);
    expect(fixture.put).not.toHaveBeenCalled();
    expect(coreRequest).toHaveBeenCalledTimes(1);
    await act(async () => {
      await fixture.cache.refresh(["reading-core"]);
    });
    await flush();
    expect(coreRequest).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("interactive-study")).toBeTruthy();
    expect(fixture.mounted).toHaveBeenCalledOnce();
    expect(screen.queryByTestId("preview-body")).toBeNull();
    await act(async () => {
      held.resolve(Response.json(core()));
    });
    await flush();
    expect(screen.getByTestId("interactive-study")).toBeTruthy();
    expect(study.currentIndex).toBe(1);
  });
  it("survives a batched A-B-A transition without retaining a retired interactive owner", async () => {
    await mount();
    await screen.findByTestId("interactive-study");
    const old = study;
    const b = createCacheScope("https://reader.test", "account-b");
    await act(async () => {
      authService.setSessionScope(b);
      fixture.cache.setScope(b);
      authService.setSessionScope(scope);
      fixture.cache.setScope(scope);
    });
    await waitFor(() => expect(fixture.mounted).toHaveBeenCalledTimes(2));
    await act(async () => {
      await old.handleClear();
    });
    expect(fixture.record).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByLabelText("Clear"));
    await waitFor(() => expect(study.currentIndex).toBe(2));
    expect(fixture.record).toHaveBeenCalledTimes(1);
  });
  it("revalidates counters on foreground without reseeding an active sentence", async () => {
    await mount();
    await screen.findByTestId("interactive-study");
    await fireEvent.press(screen.getByLabelText("Clear"));
    await waitFor(() => expect(study.currentIndex).toBe(2));
    await act(async () => {
      focusManager.setFocused(false);
    });
    await act(async () => {
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(countersRequest).toHaveBeenCalledTimes(2));
    expect(study.currentIndex).toBe(2);
    expect(study.progress.studied_count).toBe(2);
    expect(fixture.mounted).toHaveBeenCalledTimes(1);
  });
  it("waits for live preparation without a temporary reader, learning writes or lookup callbacks", async () => {
    await seed();
    const held = deferred<Response>();
    countersRequest.mockReturnValueOnce(held.promise);
    await mount();
    await screen.findByTestId("mobile-reading-loading-indicator");
    expect(screen.queryByTestId("preview-body")).toBeNull();
    expect(screen.queryByTestId("interactive-study")).toBeNull();
    expect(fixture.preview).not.toHaveBeenCalled();
    expect(fixture.put).not.toHaveBeenCalled();
    expect(fixture.record).not.toHaveBeenCalled();
    expect(fixture.activity).not.toHaveBeenCalled();
    await act(async () => {
      held.resolve(Response.json(progress()));
    });
    await screen.findByTestId("interactive-study");
    expect(study.currentIndex).toBe(1);
    expect(study.currentSentence.text).toBe("Two.");
    expect(fixture.mounted).toHaveBeenCalledTimes(1);
    expect(coreRequest).toHaveBeenCalledTimes(1);
    expect(countersRequest.mock.calls[0][1].cache).toBe("no-store");
    await fireEvent.press(screen.getByLabelText("Clear"));
    await waitFor(() => expect(study.currentIndex).toBe(2));
    await waitFor(() => expect(fixture.put).toHaveBeenCalledTimes(1));
    expect(fixture.put.mock.calls[0][0].anchor.index).toBe(2);
  });
  it.each(["live", "counters", "pending"])(
    "offers entry recovery for a failed %s read without publishing a zero-position preview",
    async (lane) => {
      await seed();
      if (lane === "pending")
        storage.getItem.mockRejectedValueOnce(new Error("storage unavailable"));
      else
        (lane === "live" ? liveRequest : countersRequest).mockResolvedValueOnce(
          new Response(null, { status: 503 }),
        );
      await mount();
      const retry = await screen.findByLabelText("Try loading book again");
      expect(screen.queryByTestId("preview-body")).toBeNull();
      expect(screen.queryByTestId("interactive-study")).toBeNull();
      expect(fixture.put).not.toHaveBeenCalled();
      await fireEvent.press(retry);
      await screen.findByTestId("interactive-study");
      expect(study.currentIndex).toBe(1);
      expect(study.progress.studied_count).toBe(1);
    },
  );
  it("does not restore old live counters or cursor into the running same-version study", async () => {
    await mount();
    await screen.findByTestId("interactive-study");
    await fireEvent.press(screen.getByLabelText("Clear"));
    await waitFor(() => expect(study.currentIndex).toBe(2));
    await act(async () => {
      publishApiMutation(scope, "POST", "/api/sentence-study/record");
    });
    await waitFor(() => expect(countersRequest).toHaveBeenCalledTimes(2));
    expect(study.currentIndex).toBe(2);
    expect(study.progress.studied_count).toBe(2);
    expect(fixture.mounted).toHaveBeenCalledTimes(1);
  });
  it.each([401, 403, 404])(
    "retires cached content after counter HTTP %s without a request loop",
    async (status) => {
      await seed();
      countersRequest.mockResolvedValueOnce(new Response(null, { status }));
      await mount();
      await screen.findByTestId("mobile-reading-load-error");
      expect(screen.queryByTestId("preview-body")).toBeNull();
      expect(screen.queryByTestId("interactive-study")).toBeNull();
      expect(fixture.put).not.toHaveBeenCalled();
      expect(countersRequest).toHaveBeenCalledTimes(1);
    },
  );
  it("a denied progress write retires its owner but keeps the exact pending cursor", async () => {
    await mount();
    await screen.findByTestId("interactive-study");
    fixture.put.mockRejectedValueOnce({ status: 403 });
    await fireEvent.press(screen.getByLabelText("Clear"));
    await screen.findByTestId("mobile-reading-load-error");
    expect(screen.queryByTestId("preview-body")).toBeNull();
    // Permission UI retires the owner immediately; it is not a disk flush
    // acknowledgement. Read through the same serialized outbox after cleanup.
    await readReadingProgressOutbox(
      storage,
      createReadingProgressBinding(scope, () => false),
      "epub",
      id,
    );
    expect(
      storage.setItem.mock.calls.map(
        ([, value]) => JSON.parse(value).anchor.index,
      ),
    ).toEqual([2, 2]);
    expect(JSON.parse(saved.get(pendingKey)!).anchor.index).toBe(2);
    expect(fixture.put).toHaveBeenCalledTimes(1);
  });
  it("keeps the exact cursor durable when denial retires the owner before its cleanup disk write finishes", async () => {
    const firstDisk = deferred<void>(),
      cleanupDisk = deferred<void>(),
      firstStarted = deferred<void>(),
      cleanupStarted = deferred<void>();
    let writes = 0;
    const heldStorage = {
      ...storage,
      setItem: vi.fn(async (key: string, value: string) => {
        writes += 1;
        if (writes === 1) {
          firstStarted.resolve();
          await firstDisk.promise;
        } else {
          cleanupStarted.resolve();
          await cleanupDisk.promise;
        }
        saved.set(key, value);
      }),
    };
    setPlatformAdapter({
      storage: heldStorage,
      visibility: { onVisibilityChange: () => () => {} },
    });
    try {
      await mount();
      await screen.findByTestId("interactive-study");
      fixture.put.mockRejectedValueOnce({ status: 403 });
      await fireEvent.press(screen.getByLabelText("Clear"));
      await firstStarted.promise;
      expect(saved.has(pendingKey)).toBe(false);
      expect(fixture.put).not.toHaveBeenCalled();
      await act(async () => {
        firstDisk.resolve();
      });
      await screen.findByTestId("mobile-reading-load-error");
      await cleanupStarted.promise;
      expect(fixture.unmounted).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId("interactive-study")).toBeNull();
      expect(screen.queryByTestId("preview-body")).toBeNull();
      expect(JSON.parse(saved.get(pendingKey)!).anchor.index).toBe(2);
      expect(
        heldStorage.setItem.mock.calls.map(
          ([, value]) => JSON.parse(value).anchor.index,
        ),
      ).toEqual([2, 2]);
      expect(fixture.put).toHaveBeenCalledTimes(1);
      let readFinished = false;
      const durable = readReadingProgressOutbox(
        heldStorage,
        createReadingProgressBinding(scope, () => false),
        "epub",
        id,
      ).then((receipt) => {
        readFinished = true;
        return receipt;
      });
      await act(async () => {});
      expect(readFinished).toBe(false);
      cleanupDisk.resolve();
      expect((await durable)?.request.anchor.index).toBe(2);
      expect(JSON.parse(saved.get(pendingKey)!).anchor.index).toBe(2);
      expect(fixture.put).toHaveBeenCalledTimes(1);
      expect(storage.removeItem).not.toHaveBeenCalled();
    } finally {
      firstDisk.resolve();
      cleanupDisk.resolve();
      await cleanupAsync();
      await readReadingProgressOutbox(
        heldStorage,
        createReadingProgressBinding(scope, () => false),
        "epub",
        id,
      );
    }
  });
  it("does not let an old answer or cleanup write through the new account", async () => {
    await mount();
    await screen.findByTestId("interactive-study");
    const old = study,
      held = deferred<unknown>();
    fixture.record.mockReturnValueOnce(held.promise);
    let answering!: Promise<unknown>;
    await act(async () => {
      answering = old.handleClear();
    });
    const b = createCacheScope("https://reader.test", "account-b");
    await act(async () => {
      authService.setSessionScope(b);
      fixture.cache.setScope(b);
    });
    await waitFor(() => expect(fixture.mounted).toHaveBeenCalledTimes(2));
    await act(async () => {
      held.resolve({ success: true });
      await answering;
    });
    expect(study.currentIndex).toBe(1);
    expect(study.progress.studied_count).toBe(1);
    expect(fixture.put).not.toHaveBeenCalled();
    expect(fixture.activity).not.toHaveBeenCalled();
    expect(JSON.parse(saved.get(pendingKey)!).anchor.index).toBe(1);
    await act(async () => {
      await old.handleClear();
    });
    expect(fixture.record).toHaveBeenCalledTimes(1);
  });
  it("does not revive a held first-A counter read after an A-B-A switch", async () => {
    await seed();
    const held = deferred<Response>();
    countersRequest.mockReturnValueOnce(held.promise);
    await mount();
    await waitFor(() => expect(countersRequest).toHaveBeenCalledTimes(1));
    const b = createCacheScope("https://reader.test", "account-b");
    await act(async () => {
      authService.setSessionScope(b);
      fixture.cache.setScope(b);
    });
    await screen.findByTestId("interactive-study");
    await act(async () => {
      authService.setSessionScope(scope);
      fixture.cache.setScope(scope);
    });
    await waitFor(() => expect(fixture.mounted).toHaveBeenCalledTimes(2));
    await act(async () => {
      held.resolve(
        Response.json({ ...progress(), studied_count: 90, current_index: 90 }),
      );
    });
    expect(study.currentIndex).toBe(1);
    expect(study.progress.studied_count).toBe(1);
  });
  it("a replacement canonical unit gets a new owner without transplanting the old pending coordinates", async () => {
    await mount();
    await screen.findByTestId("interactive-study");
    fixture.put.mockRejectedValueOnce({ status: 503 });
    await fireEvent.press(screen.getByLabelText("Clear"));
    await waitFor(() => expect(study.currentIndex).toBe(2));
    const nextId = "epub:book@u9:0",
      nextRevision = "b".repeat(64);
    coreRequest.mockImplementation(async () =>
      Response.json(core(nextId, nextRevision)),
    );
    liveRequest.mockImplementation(async () =>
      Response.json(state(nextId, nextRevision)),
    );
    countersRequest.mockImplementation(async () =>
      Response.json(progress(nextId)),
    );
    await act(async () => {
      await fixture.cache.invalidate(["reading-core"]);
    });
    await waitFor(() =>
      expect(fixture.mounted).toHaveBeenLastCalledWith(nextId),
    );
    expect(study.currentIndex).toBe(1);
    expect(study.progress.studied_count).toBe(1);
    expect(JSON.parse(saved.get(pendingKey)!).anchor.index).toBe(2);
    expect(countersRequest.mock.calls.at(-1)![0]).toContain(
      encodeURIComponent(nextId),
    );
  });
});

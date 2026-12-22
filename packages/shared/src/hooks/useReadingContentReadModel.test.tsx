import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "@noquitlingo/api";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createHookLocalDataFixture } from "./testing/localDataFixture";
import { learningSubjectResource } from "../localData/features/learning";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { readingCoreResource } from "../clientCache/resources/readingCore";
import { createClientReadQueryClient } from "./clientReadQueryLifecycle";
import {
  useReadingContentReadModel,
  type ReadPendingReadingProgress,
} from "./useReadingContentReadModel";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import type { PrepareReadingProgress } from "../utils/readingProgressPreparation";
import { createCacheScope } from "../clientCache/identity";
import { createReadingProgressBinding } from "../utils/readingProgressBinding";
import {
  createReadingBookmarkController,
  readingBookmarkIdentity,
} from "../utils/readingBookmarkController";
import { saveReadingBookmark } from "../utils/readingBookmarkStore";
import type { ReadingBookmarkFactory } from "./useReadingContentReadModel";
import type { ReadingCore } from "../clientCache/resources/readingCore";
import {
  createReadingNavigationIntent,
  type ReadingNavigationIntent,
} from "../clientCache/readingNavigationIntent";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const sourceId = "epub:book@u8:0";
const revision = "a".repeat(64),
  nextRevision = "b".repeat(64);
function body(coreRevision = revision, title = "Saved chapter"): ReadingCore {
  return {
    requested_source_id: sourceId,
    id: sourceId,
    source_type: "epub",
    core_revision: coreRevision,
    title,
    full_text: "One. Two.",
    sentence_count: 2,
    blocks: [
      {
        type: "paragraph",
        text: "One. Two.",
        sentences: ["One.", "Two."],
        white_space: "normal",
      },
    ],
    metadata: { artifact_key: coreRevision, filename: "book.epub" },
  };
}
function state(coreRevision = revision, index = 1) {
  return {
    requested_source_id: sourceId,
    id: sourceId,
    source_type: "epub",
    core_revision: coreRevision,
    study_highlights: ["two"],
    unclear_sentences: [],
    metadata: { resume_anchor: { kind: "sentence", index } },
    reader_bootstrap: {
      schema_version: 1,
      navigation: { previous: null, next: null },
      lookup: { count: 1, capped: false },
      revisions: { core: coreRevision, study: "content:1" },
    },
  };
}
let cache: ClientReadCache;
let queries: ReturnType<typeof createClientReadQueryClient>;
let tree: ReactTestRenderer | undefined;
let model: ReturnType<typeof useReadingContentReadModel>;
let coreRequest: ReturnType<typeof vi.fn<NavigationRequest>>;
let stateRequest: ReturnType<typeof vi.fn<NavigationRequest>>;
let pending: ReturnType<typeof vi.fn<ReadPendingReadingProgress>>;
let request: NavigationRequest;
let enabled: boolean;
let bootstrap: boolean;
let prepareProgress: PrepareReadingProgress | undefined;
let createBookmark: ReadingBookmarkFactory | undefined;
let navigationIntent: ReadingNavigationIntent | undefined;
let ownerEpoch: number;
const navigation = (isCurrent = () => true) =>
  createReadingNavigationIntent({
    cache,
    previousSourceId: "epub:book@u8:9",
    previousRevision: revision,
    nextSourceId: sourceId,
    targetSourceId: sourceId,
    isCurrent,
  })!;
const exactCorePath = `/api/content/reading/core?${new URLSearchParams({ source_id: sourceId, include_sentences: "false" })}`;
async function enableLocalBookmarks(index = 1) {
  cache.setScope(createCacheScope("https://reading.test", "a"));
  const admission = cache.getAdmission();
  const rows = new Map<string, string>();
  const storage = {
    getItem: async (key: string) => rows.get(key) ?? null,
    setItem: async (key: string, raw: string) => {
      rows.set(key, raw);
    },
    removeItem: async (key: string) => {
      rows.delete(key);
    },
    readReadingProgressKeys: () => [...rows.keys()],
  };
  const binding = createReadingProgressBinding(
    admission.scope!,
    () => cache.getAdmission() === admission,
  );
  const owner = {
    storage,
    binding,
    identity: readingBookmarkIdentity(body()),
    signal: new AbortController().signal,
  };
  await saveReadingBookmark(owner, { kind: "sentence", index });
  createBookmark = (core) =>
    createReadingBookmarkController({
      ...owner,
      identity: readingBookmarkIdentity(core),
      transport: {
        resolve: async () => {
          throw new Error("offline");
        },
        send: async () => {
          throw new Error("offline");
        },
      },
    });
}
function View() {
  model = useReadingContentReadModel({
    cache,
    request,
    sourceId,
    locale: "en-US",
    includeSentences: false,
    includeCollocationBootstrap: bootstrap,
    readPendingProgress: pending,
    prepareProgress,
    createBookmark,
    queryClient: queries.client,
    enabled,
    navigationIntent,
    ownerEpoch,
  });
  return <title>{model.data.article?.title ?? "empty"}</title>;
}
async function flush() {
  await act(async () => {
    for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(1);
  });
}
async function mount() {
  await act(async () => {
    tree = create(<View />);
  });
  await flush();
}
async function seed() {
  await cache.read(
    readingCoreResource(request, {
      sourceId,
      locale: "en-US",
      includeSentences: false,
    }),
  );
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  const log = console.error;
  vi.spyOn(console, "error").mockImplementation((...args) => {
    if (!String(args[0]).includes("react-test-renderer is deprecated"))
      log(...args);
  });
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("backend-a/account-a");
  queries = createClientReadQueryClient(cache);
  coreRequest = vi.fn(async () =>
    Response.json(body(), { headers: { ETag: 'W/"a"' } }),
  );
  stateRequest = vi.fn(async () =>
    Response.json(state(), { headers: { "Cache-Control": "no-store" } }),
  );
  request = (path, init) =>
    path.includes("/reading/core?")
      ? coreRequest(path, init)
      : stateRequest(path, init);
  pending = vi.fn(async () => null);
  enabled = true;
  bootstrap = false;
  prepareProgress = undefined;
  createBookmark = undefined;
  navigationIntent = undefined;
  ownerEpoch = 0;
});
afterEach(async () => {
  await act(async () => {
    tree?.unmount();
  });
  tree = undefined;
  queries.dispose();
  cache.dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("Reading content read model", () => {
  it("prepares ordinary lookups in a mixed chapter even when Sentence Study is unavailable", async () => {
    cache.setScope(createCacheScope("https://reading.test", "a"));
    const local = await createHookLocalDataFixture(cache);
    try {
      const core = body();
      Object.assign(core.metadata, {
        content_language: "en",
        content_profile: "mixed",
        progress_unit: "sentence",
        capabilities: { supports_sentence_study: false },
      });
      coreRequest.mockImplementation(async () => Response.json(core));
      const prepare = vi.spyOn(api, "apiGet").mockResolvedValue({
        protocol_version: 3,
        domain: "study",
        learning_language: "en",
        target: sourceId,
        content_revision: revision,
        basis: `sha256:${"c".repeat(64)}`,
        data: { source_type: "epub", sentence_total: 2, progress: {} },
      });
      await mount();
      expect(prepare).toHaveBeenCalledWith(
        `/api/learning/local/prepare/study/${encodeURIComponent(sourceId)}`,
        expect.anything(),
      );
      const saved = await learningSubjectResource("study", sourceId, "en").read(
        await local.runtime.context(),
      );
      expect(saved.data?.snapshot.content_revision).toBe(revision);
    } finally {
      local.dispose();
    }
  });

  it.each([
    { content_language: "en", progress_unit: "page" },
    { content_language: "de", progress_unit: "sentence" },
  ])(
    "keeps $content_language/$progress_unit content readable without preparing sentence lookups",
    async (metadata) => {
      cache.setScope(createCacheScope("https://reading.test", "a"));
      const local = await createHookLocalDataFixture(cache);
      try {
        const core = body();
        Object.assign(core.metadata, metadata);
        coreRequest.mockImplementation(async () => Response.json(core));
        const prepare = vi
          .spyOn(api, "apiGet")
          .mockRejectedValue(new Error("unexpected request"));
        await mount();
        expect(model.data.article?.id).toBe(sourceId);
        expect(prepare).not.toHaveBeenCalled();
      } finally {
        local.dispose();
      }
    },
  );

  it("hints once on a cold foreground demand, not retries or refreshes", async () => {
    navigationIntent = navigation();
    // No validators: an exact retry must be due to retired intent, not ETag handling.
    coreRequest.mockImplementation(async () => Response.json(body()));
    await mount();
    expect(coreRequest).toHaveBeenCalledTimes(1);
    expect(coreRequest.mock.calls[0][0]).toContain(
      "navigation_from_source_id=",
    );
    expect(coreRequest.mock.calls[0][0]).toContain(
      `navigation_from_revision=${revision}`,
    );
    const key = queries.client
      .getQueryCache()
      .findAll({ queryKey: ["reading-core"] })[0].queryKey;
    await act(async () => {
      await model.actions.retry();
    });
    await flush();
    await act(async () => {
      await cache.refresh(["reading-core"]);
    });
    await flush();
    expect(coreRequest.mock.calls.slice(1).map(([path]) => path)).toEqual([
      exactCorePath,
      exactCorePath,
    ]);
    expect(
      queries.client
        .getQueryCache()
        .findAll({ queryKey: ["reading-core"] })
        .map((query) => query.queryKey),
    ).toEqual([key]);
    expect(
      stateRequest.mock.calls.every(
        ([path]) => !path.includes("navigation_from"),
      ),
    ).toBe(true);
  });

  it("retires fresh disk and existing Query hits before later forced exact retries", async () => {
    coreRequest.mockImplementation(async () => Response.json(body()));
    await seed();
    await flush();
    expect((await cache.usage()).entries).toBe(1);
    navigationIntent = navigation();
    const diskRetired = vi.spyOn(navigationIntent, "retire");
    await mount();
    expect(diskRetired).toHaveBeenCalled();
    expect(coreRequest).toHaveBeenCalledTimes(1);
    await act(async () => {
      await model.actions.retry();
    });
    await flush();
    expect(coreRequest.mock.calls[1][0]).toBe(exactCorePath);
    const key = queries.client
      .getQueryCache()
      .findAll({ queryKey: ["reading-core"] })[0].queryKey;
    await act(async () => {
      tree!.unmount();
    });
    tree = undefined;
    navigationIntent = navigation();
    const queryRetired = vi.spyOn(navigationIntent, "retire");
    const cacheRead = vi.spyOn(cache, "read");
    await mount();
    expect(cacheRead).not.toHaveBeenCalled();
    expect(queryRetired).toHaveBeenCalled();
    expect(coreRequest).toHaveBeenCalledTimes(2);
    await act(async () => {
      await model.actions.retry();
    });
    await flush();
    expect(coreRequest.mock.calls[2][0]).toBe(exactCorePath);
    expect(
      queries.client
        .getQueryCache()
        .findAll({ queryKey: ["reading-core"] })
        .map((query) => query.queryKey),
    ).toEqual([key]);
  });

  it.each([false, true])(
    "retires a joined demand (unmount: %s) without cancelling the shared flight",
    async (unmount) => {
      let finish!: (response: Response) => void;
      coreRequest.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const existing = seed();
      await flush();
      expect(coreRequest).toHaveBeenCalledTimes(1);
      navigationIntent = navigation();
      const retired = vi.spyOn(navigationIntent, "retire");
      await mount();
      expect(retired).not.toHaveBeenCalled();
      expect(model.data.isRefreshing).toBe(true);
      if (unmount) {
        await act(async () => {
          tree!.unmount();
        });
        tree = undefined;
        await flush();
        expect(retired).toHaveBeenCalled();
        expect(coreRequest.mock.calls[0][1]?.signal?.aborted).toBe(false);
      }
      await act(async () => {
        finish(Response.json(body()));
        await existing;
      });
      await flush();
      expect(retired).toHaveBeenCalled();
      if (unmount) await mount();
      await act(async () => {
        await model.actions.retry();
      });
      await flush();
      expect(coreRequest.mock.calls.map(([path]) => path)).toEqual([
        exactCorePath,
        exactCorePath,
      ]);
    },
  );

  it.each(["disabled", "obsolete", "A-B-A"])(
    "never hints after %s ownership",
    async (reason) => {
      let current = true;
      navigationIntent = navigation(() => current);
      if (reason === "disabled") enabled = false;
      if (reason === "obsolete") current = false;
      if (reason === "A-B-A") {
        cache.setScope("backend-b/account-b");
        cache.setScope("backend-a/account-a");
      }
      await mount();
      if (reason === "disabled") {
        expect(coreRequest).not.toHaveBeenCalled();
        enabled = true;
        await act(async () => {
          tree!.update(<View />);
        });
        await flush();
      }
      expect(model.data.stateReady).toBe(true);
      expect(coreRequest.mock.calls.map(([path]) => path)).toEqual([
        exactCorePath,
      ]);
    },
  );

  it("retires an unused intent when committed owner identity changes during cache restoration", async () => {
    const storage = createMemoryCacheStorage();
    let finish!: () => void;
    const restoring = new Promise<void>((resolve) => {
      finish = resolve;
    });
    queries.dispose();
    cache.dispose();
    cache = new ClientReadCache({
      ...storage,
      read: async (...args) => {
        await restoring;
        return storage.read(...args);
      },
    });
    cache.setScope("backend-a/account-a");
    queries = createClientReadQueryClient(cache);
    navigationIntent = navigation();
    const retired = vi.spyOn(navigationIntent, "retire");
    await mount();
    expect(coreRequest).not.toHaveBeenCalled();
    expect(retired).not.toHaveBeenCalled();
    ownerEpoch++;
    await act(async () => {
      tree!.update(<View />);
    });
    expect(retired).toHaveBeenCalled();
    await act(async () => {
      finish();
    });
    await flush();
    expect(coreRequest.mock.calls.map(([path]) => path)).toEqual([
      exactCorePath,
    ]);
  });

  it("does not lose an access denial when cached-core arrival replaces a speculative live Query", async () => {
    await enableLocalBookmarks();
    prepareProgress = vi.fn(async () => false);
    stateRequest.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await mount();
    expect(model.data.stateReady).toBe(false);
    expect(model.data.article).toBeUndefined();
    expect(model.data.error).toMatchObject({ code: "forbidden" });
  });
  it("restores a normal Reading bookmark from eligible cached text while both HTTP reads are offline", async () => {
    await enableLocalBookmarks();
    await seed();
    coreRequest.mockRejectedValue(new Error("offline"));
    stateRequest.mockRejectedValue(new Error("offline"));
    await mount();
    expect(model.data.stateReady).toBe(true);
    expect(model.data.learningStateReady).toBe(false);
    expect(model.data.error).toBeNull();
    expect(model.data.article?.metadata.resume_anchor).toEqual({
      kind: "sentence",
      index: 1,
    });
    await act(async () => {
      await model.data.bookmark!.save({
        source_type: "epub",
        source_id: sourceId,
        anchor: { kind: "sentence", index: 0 },
      });
    });
    expect(model.data.article?.metadata.resume_anchor).toEqual({
      kind: "sentence",
      index: 1,
    });
    await act(async () => {
      tree!.unmount();
    });
    await mount();
    expect(model.data.stateReady).toBe(true);
    expect(model.data.article?.metadata.resume_anchor).toEqual({
      kind: "sentence",
      index: 0,
    });
  });

  it("adds matching live learning decorations without replacing the local entry cursor", async () => {
    await enableLocalBookmarks();
    let finish!: (response: Response) => void;
    stateRequest.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await mount();
    expect(model.data.stateReady).toBe(true);
    expect(model.data.learningStateReady).toBe(false);
    await act(async () => {
      finish(Response.json(state(revision, 0)));
    });
    await flush();
    expect(model.data.learningStateReady).toBe(true);
    expect(model.data.article?.metadata.resume_anchor).toEqual({
      kind: "sentence",
      index: 1,
    });
    expect(model.data.article).toMatchObject({ study_highlights: ["two"] });
  });

  it("keeps the local bookmark owner alive through StrictMode's effect probe", async () => {
    await enableLocalBookmarks();
    stateRequest.mockRejectedValue(new Error("offline"));
    await act(async () => {
      tree = create(
        <React.StrictMode>
          <View />
        </React.StrictMode>,
      );
    });
    await flush();
    expect(model.data.stateReady).toBe(true);
    expect(model.data.bookmarkState.localFailure).toBe(false);
  });
  it("restarts both cached text and live resume after a batched admission round trip", async () => {
    let finishCore!: (value: Response) => void;
    let finishState!: (value: Response) => void;
    coreRequest.mockReturnValueOnce(
      new Promise((resolve) => {
        finishCore = resolve;
      }),
    );
    stateRequest.mockReturnValueOnce(
      new Promise((resolve) => {
        finishState = resolve;
      }),
    );
    await mount();
    expect(model.data.stateReady).toBe(false);
    coreRequest.mockResolvedValue(
      Response.json(body(revision, "Reopened chapter")),
    );
    stateRequest.mockResolvedValue(Response.json(state(revision, 1)));
    await act(async () => {
      cache.setScope(null);
      cache.setScope("backend-a/account-a");
    });
    await flush();
    expect(model.data.article?.title).toBe("Reopened chapter");
    expect(model.data.stateReady).toBe(true);
    expect(coreRequest).toHaveBeenCalledTimes(2);
    expect(stateRequest).toHaveBeenCalledTimes(2);
    finishCore(Response.json(body(revision, "Old chapter")));
    finishState(Response.json(state(revision, 0)));
    await flush();
    expect(model.data.article?.title).toBe("Reopened chapter");
    expect(model.data.article?.metadata.resume_anchor).toEqual({
      kind: "sentence",
      index: 1,
    });
    expect(model.data.stateReady).toBe(true);
  });
  it("shows cached text but waits for separate progress preparation before pending/live reads", async () => {
    await seed();
    let release!: (value: boolean) => void;
    prepareProgress = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          release = resolve;
        }),
    );
    await mount();
    expect(model.data.article?.title).toBe("Saved chapter");
    expect(model.data.stateReady).toBe(false);
    expect(pending).not.toHaveBeenCalled();
    expect(stateRequest).not.toHaveBeenCalled();
    await act(async () => {
      release(true);
    });
    await flush();
    expect(model.data.stateReady).toBe(true);
    expect(pending).toHaveBeenCalledTimes(1);
    expect(stateRequest).toHaveBeenCalledTimes(1);
  });
  it("a preparation failure retains text and is retried before granting write authority", async () => {
    await seed();
    prepareProgress = vi
      .fn()
      .mockRejectedValueOnce(new Error("needs decision"))
      .mockResolvedValue(false);
    await mount();
    expect(model.data.article?.title).toBe("Saved chapter");
    expect(model.data.stateReady).toBe(false);
    expect(stateRequest).not.toHaveBeenCalled();
    await act(async () => {
      await model.actions.retry();
    });
    await flush();
    expect(model.data.stateReady).toBe(true);
    expect(prepareProgress).toHaveBeenCalledTimes(2);
  });
  it("reruns preparation and live state after content identity/revision changes", async () => {
    prepareProgress = vi.fn(async () => false);
    await mount();
    expect(model.data.stateReady).toBe(true);
    coreRequest.mockImplementation(async () =>
      Response.json(body(nextRevision)),
    );
    stateRequest.mockImplementation(async () =>
      Response.json(state(nextRevision)),
    );
    await act(async () => {
      await cache.invalidateScope(cache.getScope()!, ["reading-core"]);
    });
    await flush();
    expect(model.data.core?.core_revision).toBe(nextRevision);
    // The retired owner first stages its final cursor. Its replacement then
    // starts preparation, and only that completion enables the state queries.
    await flush();
    expect(model.data.stateReady).toBe(true);
    expect(prepareProgress).toHaveBeenCalledTimes(2);
  });
  it("shows saved text before a hung live cursor, without initializing at zero", async () => {
    await seed();
    let release!: (value: Response) => void;
    stateRequest.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    await mount();
    expect(model.data.article?.title).toBe("Saved chapter");
    expect(model.data.stateReady).toBe(false);
    expect(model.data.article?.metadata.resume_anchor).toBeUndefined();
    expect(coreRequest).toHaveBeenCalledTimes(1);
    await act(async () => {
      release(Response.json(state()));
    });
    await flush();
    expect(model.data.stateReady).toBe(true);
    expect(model.data.article?.metadata.resume_anchor).toEqual({
      kind: "sentence",
      index: 1,
    });
  });
  it("loads core and live state concurrently on a cold visit", async () => {
    coreRequest.mockImplementationOnce(() => new Promise(() => {}));
    await mount();
    expect(coreRequest).toHaveBeenCalledTimes(1);
    expect(stateRequest).toHaveBeenCalledTimes(1);
    expect(model.data.article).toBeUndefined();
    expect(model.data.stateReady).toBe(false);
  });
  it("does not reuse old live state as tracking authority after disabling and re-enabling the same observer", async () => {
    await mount();
    expect(model.data.stateReady).toBe(true);
    enabled = false;
    await act(async () => {
      tree!.update(<View />);
    });
    await flush();
    expect(model.data.article).toBeUndefined();
    stateRequest.mockImplementationOnce(() => new Promise(() => {}));
    enabled = true;
    await act(async () => {
      tree!.update(<View />);
    });
    await flush();
    expect(model.data.article?.title).toBe("Saved chapter");
    expect(model.data.stateReady).toBe(false);
    expect(stateRequest).toHaveBeenCalledTimes(2);
  });
  it("overlays only canonical pending progress and sends it as the optional collocation hint", async () => {
    await seed();
    bootstrap = true;
    pending.mockResolvedValue({
      source_id: sourceId,
      source_type: "epub",
      anchor: { kind: "sentence", index: 0 },
    });
    await mount();
    expect(model.data.stateReady).toBe(true);
    expect(model.data.article?.metadata.resume_anchor).toEqual({
      kind: "sentence",
      index: 0,
    });
    expect(stateRequest.mock.calls[0][0]).toContain(
      "collocation_anchor_index=0",
    );
    expect(pending.mock.calls[0][0]).toEqual({
      source_id: sourceId,
      source_type: "epub",
    });
  });
  it("keeps core display but no ready cursor when the local pending store fails", async () => {
    await seed();
    pending.mockRejectedValue(new Error("private storage path"));
    await mount();
    expect(model.data.article?.title).toBe("Saved chapter");
    expect(model.data.stateReady).toBe(false);
    expect(model.data.error).toMatchObject({ code: "unavailable" });
  });
  it("repairs a new content version without presenting state for the wrong text or reusing intent", async () => {
    coreRequest.mockImplementation(async () => Response.json(body()));
    await seed();
    navigationIntent = navigation();
    stateRequest.mockImplementation(async () =>
      Response.json(state(nextRevision)),
    );
    let release!: (value: Response) => void;
    coreRequest.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    await mount();
    expect(model.data.article?.title).toBe("Saved chapter");
    expect(model.data.stateReady).toBe(false);
    expect(coreRequest).toHaveBeenCalledTimes(2);
    await act(async () => {
      release(Response.json(body(nextRevision, "Updated chapter")));
    });
    await flush();
    expect(model.data.article?.title).toBe("Updated chapter");
    expect(model.data.stateReady).toBe(true);
    expect(coreRequest).toHaveBeenCalledTimes(2);
    expect(coreRequest.mock.calls[1][0]).toBe(exactCorePath);
  });
  it("retains the readable core on a transient live failure and retries explicitly", async () => {
    await seed();
    stateRequest.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await mount();
    expect(model.data.article?.title).toBe("Saved chapter");
    expect(model.data.stateReady).toBe(false);
    expect(model.data.error).toMatchObject({ code: "unavailable" });
    await act(async () => {
      await model.actions.retry();
    });
    await flush();
    expect(model.data.stateReady).toBe(true);
  });
  it("bounds automatic repair even when a server keeps publishing different mismatched versions", async () => {
    await seed();
    let version = 0;
    stateRequest.mockImplementation(async () =>
      Response.json(state((++version).toString(16).padStart(64, "0"))),
    );
    await mount();
    await flush();
    await flush();
    expect(model.data.stateReady).toBe(false);
    expect(model.data.article?.title).toBe("Saved chapter");
    expect(model.data.error).toMatchObject({ code: "unavailable" });
    const attempts = stateRequest.mock.calls.length;
    expect(attempts).toBeLessThanOrEqual(4);
    await flush();
    expect(stateRequest).toHaveBeenCalledTimes(attempts);
  });
  it("removes denied content and does not automatically request it again", async () => {
    await seed();
    stateRequest.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await mount();
    expect(model.data.article).toBeUndefined();
    expect(model.data.stateReady).toBe(false);
    await flush();
    expect(coreRequest).toHaveBeenCalledTimes(1);
    expect(stateRequest).toHaveBeenCalledTimes(1);
  });
  it("fences a delayed old-account result and reads the new account independently", async () => {
    await seed();
    let release!: (value: Response) => void;
    stateRequest.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    await mount();
    coreRequest.mockImplementation(async () =>
      Response.json(body(revision, "Account B chapter")),
    );
    await act(async () => {
      cache.setScope("backend-b/account-b");
    });
    await flush();
    expect(model.data.article?.title).toBe("Account B chapter");
    expect(model.data.stateReady).toBe(true);
    await act(async () => {
      release(Response.json(state(nextRevision)));
    });
    await flush();
    expect(model.data.article?.title).toBe("Account B chapter");
    expect(coreRequest).toHaveBeenCalledTimes(2);
  });
  it("does not restart a live read after unmount during revision repair", async () => {
    await seed();
    stateRequest.mockImplementation(async () =>
      Response.json(state(nextRevision)),
    );
    let release!: (value: Response) => void;
    coreRequest.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    await mount();
    const count = stateRequest.mock.calls.length;
    await act(async () => {
      tree?.unmount();
    });
    tree = undefined;
    await act(async () => {
      release(Response.json(body(nextRevision)));
    });
    await flush();
    expect(stateRequest).toHaveBeenCalledTimes(count);
  });
});

import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientCache/clientReadCache";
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

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const sourceId = "epub:book@u8:0";
const revision = "a".repeat(64),
  nextRevision = "b".repeat(64);
function body(coreRevision = revision, title = "Saved chapter") {
  return {
    requested_source_id: sourceId,
    id: sourceId,
    source_type: "epub",
    core_revision: coreRevision,
    title,
    full_text: "One. Two.",
    sentence_count: 2,
    blocks: [
      { type: "paragraph", text: "One. Two.", sentences: ["One.", "Two."] },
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
    identity: readingBookmarkIdentity(body() as ReadingCore),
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
  it("does not lose an access denial when cached-core arrival replaces a speculative live Query", async () => {
    await enableLocalBookmarks();
    prepareProgress = vi.fn(async () => false);
    stateRequest.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await mount();
    expect(model.data.stateReady).toBe(false);
    expect(model.data.article).toBeUndefined();
    expect(model.data.error?.code).toBe("forbidden");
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
    expect(
      (model.data.article as { study_highlights: string[] }).study_highlights,
    ).toEqual(["two"]);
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
  it("repairs a new content version without presenting state for the wrong text", async () => {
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

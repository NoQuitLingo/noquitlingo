import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { readingCoreResource } from "../clientCache/resources/readingCore";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import { createReadingNavigationIntent } from "../clientCache/readingNavigationIntent";
import { loadReadingContent } from "./loadReadingContent";

const id = "epub:book@u8:0",
  revision = "a".repeat(64),
  nextRevision = "b".repeat(64);
const core = (version = revision) => ({
  requested_source_id: id,
  id,
  source_type: "epub",
  core_revision: version,
  title: "Saved chapter",
  full_text: "One. Two.",
  sentence_count: 2,
  blocks: [
    { type: "paragraph", text: "One. Two.", sentences: ["One.", "Two."] },
  ],
  metadata: { filename: "book.epub", artifact_key: version },
});
const state = (version = revision) => ({
  requested_source_id: id,
  id,
  source_type: "epub",
  core_revision: version,
  study_highlights: ["two"],
  unclear_sentences: [],
  metadata: { resume_anchor: { kind: "sentence", index: 1 } },
  reader_bootstrap: {
    schema_version: 1,
    navigation: { previous: null, next: null },
    lookup: { count: 0, capped: false },
    revisions: { core: version, study: "content:1" },
  },
});
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
let cache: ClientReadCache;
let coreRequest: ReturnType<typeof vi.fn<NavigationRequest>>;
let liveRequest: ReturnType<typeof vi.fn<NavigationRequest>>;
const request: NavigationRequest = (path, init) =>
  path.includes("/reading/core?")
    ? coreRequest(path, init)
    : liveRequest(path, init);
const navigation = () =>
  createReadingNavigationIntent({
    cache,
    previousSourceId: "epub:book@u8:9",
    previousRevision: revision,
    nextSourceId: id,
    targetSourceId: id,
    isCurrent: () => true,
  })!;
const exactCorePath = `/api/content/reading/core?${new URLSearchParams({ source_id: id, include_sentences: "false" })}`;
const options = () => ({
  cache,
  request,
  sourceId: id,
  locale: "en-US",
  signal: new AbortController().signal,
});
const seed = () =>
  cache.read(
    readingCoreResource(request, {
      sourceId: id,
      locale: "en-US",
      includeSentences: false,
    }),
  );
beforeEach(() => {
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("scope-a");
  coreRequest = vi.fn(async () => Response.json(core()));
  liveRequest = vi.fn(async () => Response.json(state()));
});
afterEach(() => cache.dispose());

describe("imperative Reading content adapter", () => {
  it.each([
    [undefined, "es"],
    ["und", "und"],
  ] as const)(
    "samples a retained chapter only when no decision exists (%s)",
    async (tag, expected) => {
      const original = core();
      const text = "El libro y el pan.";
      coreRequest.mockResolvedValueOnce(
        Response.json({
          ...original,
          full_text: text,
          blocks: [{ type: "paragraph", text, sentences: [text] }],
          sentence_count: 1,
          metadata: { ...original.metadata, content_language: tag },
        }),
      );
      await seed();
      await vi.waitFor(async () =>
        expect((await cache.usage()).entries).toBe(1),
      );
      const restored = await cache.read(
        readingCoreResource(request, {
          sourceId: id,
          locale: "en-US",
          includeSentences: false,
        }),
        { cacheOnly: true },
      );
      expect(restored.data.metadata.content_language).toBe(expected);
      expect(coreRequest).toHaveBeenCalledTimes(1);
    },
  );

  it("hints once on foreground demand and never hints state or an explicit retry", async () => {
    const navigationIntent = navigation();
    await loadReadingContent({ ...options(), navigationIntent });
    expect(coreRequest.mock.calls[0][0]).toContain(
      "navigation_from_source_id=",
    );
    expect(coreRequest.mock.calls[0][0]).toContain(
      `navigation_from_revision=${revision}`,
    );
    expect(liveRequest.mock.calls[0][0]).not.toContain("navigation_from");
    await loadReadingContent({ ...options(), navigationIntent, force: true });
    expect(coreRequest.mock.calls[1][0]).toBe(exactCorePath);
  });

  it.each(["disk", "joined"])(
    "retires a %s hit before a mismatched-state repair can use it",
    async (hit) => {
      const held = deferred<Response>();
      if (hit === "joined") coreRequest.mockReturnValueOnce(held.promise);
      const existing = seed();
      if (hit === "disk") {
        await existing;
        await vi.waitFor(async () =>
          expect((await cache.usage()).entries).toBe(1),
        );
      } else
        await vi.waitFor(() => expect(coreRequest).toHaveBeenCalledTimes(1));
      liveRequest.mockImplementation(async () =>
        Response.json(state(nextRevision)),
      );
      coreRequest.mockImplementation(async () =>
        Response.json(core(nextRevision)),
      );
      const navigationIntent = navigation();
      const retired = vi.spyOn(navigationIntent, "retire");
      const prepareProgress = vi.fn(async () => {
        expect(retired).toHaveBeenCalled();
        return false;
      });
      const loading = loadReadingContent({
        ...options(),
        navigationIntent,
        prepareProgress,
      });
      held.resolve(Response.json(core()));
      await existing;
      expect((await loading).core.core_revision).toBe(nextRevision);
      expect(coreRequest.mock.calls.map(([path]) => path)).toEqual([
        exactCorePath,
        exactCorePath,
      ]);
    },
  );

  it("retires cancellation without aborting a different consumer's joined core flight", async () => {
    const held = deferred<Response>();
    coreRequest.mockReturnValueOnce(held.promise);
    const existing = seed();
    await vi.waitFor(() => expect(coreRequest).toHaveBeenCalledTimes(1));
    const controller = new AbortController();
    const navigationIntent = navigation();
    const retired = vi.spyOn(navigationIntent, "retire");
    const loading = loadReadingContent({
      ...options(),
      navigationIntent,
      signal: controller.signal,
    });
    const rejected = expect(loading).rejects.toMatchObject({
      code: "obsolete",
    });
    controller.abort();
    await rejected;
    expect(retired).toHaveBeenCalled();
    expect(coreRequest.mock.calls[0][1].signal.aborted).toBe(false);
    held.resolve(Response.json(core()));
    expect((await existing).data.id).toBe(id);
    await loadReadingContent({ ...options(), navigationIntent, force: true });
    expect(coreRequest.mock.calls[1][0]).toBe(exactCorePath);
  });

  it.each(["aborted", "unadmitted", "invalid-source"])(
    "retires early %s entry failures",
    async (failure) => {
      const navigationIntent = navigation();
      const retired = vi.spyOn(navigationIntent, "retire");
      const controller = new AbortController();
      if (failure === "aborted") controller.abort();
      if (failure === "unadmitted") cache.setScope(null);
      await expect(
        loadReadingContent({
          ...options(),
          sourceId: failure === "invalid-source" ? "invalid" : id,
          signal: controller.signal,
          navigationIntent,
        }),
      ).rejects.toMatchObject({
        code: failure === "invalid-source" ? "invalid-response" : "obsolete",
      });
      expect(retired).toHaveBeenCalled();
      expect(coreRequest).not.toHaveBeenCalled();
      expect(liveRequest).not.toHaveBeenCalled();
    },
  );

  it("keeps the core visible while preparation waits and rereads live state after replay", async () => {
    await seed();
    const prepared = deferred<boolean>(),
      ready = vi.fn(),
      onCore = vi.fn(),
      readPendingProgress = vi.fn(async () => null);
    liveRequest.mockResolvedValueOnce(
      Response.json({
        ...state(),
        metadata: { resume_anchor: { kind: "sentence", index: 0 } },
      }),
    );
    const prepareProgress = vi.fn(() => prepared.promise);
    const loading = loadReadingContent({
      ...options(),
      onCore,
      prepareProgress,
      readPendingProgress,
    }).then((value) => {
      ready(value);
      return value;
    });
    await vi.waitFor(() => expect(prepareProgress).toHaveBeenCalled());
    expect(onCore).toHaveBeenCalled();
    expect(readPendingProgress).not.toHaveBeenCalled();
    expect(ready).not.toHaveBeenCalled();
    expect(liveRequest).toHaveBeenCalledTimes(1);
    prepared.resolve(true);
    expect((await loading).article.metadata.resume_anchor).toEqual({
      kind: "sentence",
      index: 1,
    });
    expect(liveRequest).toHaveBeenCalledTimes(2);
  });
  it("an empty preparation does not add an unnecessary live request", async () => {
    const prepareProgress = vi.fn(async () => false);
    await loadReadingContent({ ...options(), prepareProgress });
    expect(prepareProgress).toHaveBeenCalledWith(
      { source_type: "epub", source_id: id },
      expect.any(AbortSignal),
    );
    expect(liveRequest).toHaveBeenCalledTimes(1);
  });
  it("does not enable a reader with a speculative cursor if the post-replay live read fails", async () => {
    liveRequest
      .mockResolvedValueOnce(Response.json(state()))
      .mockResolvedValueOnce(Response.json({}, { status: 503 }));
    await expect(
      loadReadingContent({ ...options(), prepareProgress: async () => true }),
    ).rejects.toMatchObject({ code: "unavailable" });
  });
  it("a failed preparation retains the preview but does not read pending state as authority", async () => {
    const onCore = vi.fn(),
      readPendingProgress = vi.fn(async () => null);
    await expect(
      loadReadingContent({
        ...options(),
        onCore,
        readPendingProgress,
        prepareProgress: async () => {
          throw new Error("conflict");
        },
      }),
    ).rejects.toMatchObject({ code: "unavailable" });
    expect(onCore).toHaveBeenCalled();
    expect(readPendingProgress).not.toHaveBeenCalled();
  });
  it("publishes a saved core before a held live cursor and returns only matched ready data", async () => {
    await seed();
    const live = deferred<Response>();
    liveRequest.mockReturnValueOnce(live.promise);
    const onCore = vi.fn(),
      ready = vi.fn();
    const result = loadReadingContent({ ...options(), onCore }).then(
      (value) => {
        ready(value);
        return value;
      },
    );
    await vi.waitFor(() => expect(onCore).toHaveBeenCalled());
    expect(onCore.mock.calls[0][0].data.metadata.resume_anchor).toBeUndefined();
    expect(ready).not.toHaveBeenCalled();
    live.resolve(Response.json(state()));
    expect((await result).article.metadata.resume_anchor).toEqual({
      kind: "sentence",
      index: 1,
    });
    expect(coreRequest).toHaveBeenCalledTimes(1);
  });
  it("starts cold core and state reads concurrently", async () => {
    const body = deferred<Response>(),
      live = deferred<Response>();
    coreRequest.mockReturnValueOnce(body.promise);
    liveRequest.mockReturnValueOnce(live.promise);
    const result = loadReadingContent(options());
    await vi.waitFor(() => {
      expect(liveRequest).toHaveBeenCalledTimes(1);
      expect(coreRequest).toHaveBeenCalledTimes(1);
    });
    body.resolve(Response.json(core()));
    live.resolve(Response.json(state()));
    expect((await result).article.id).toBe(id);
  });
  it("reads pending progress for the canonical source, not an alias coordinate", async () => {
    const canonical = "epub:new-book@u9:0";
    coreRequest.mockImplementation(async () =>
      Response.json({ ...core(), id: canonical }),
    );
    liveRequest.mockImplementation(async () =>
      Response.json({ ...state(), id: canonical }),
    );
    const pending = vi.fn(
      async (source: { source_id: string; source_type: string }) => ({
        ...source,
        anchor: { kind: "sentence" as const, index: 7 },
      }),
    );
    const result = await loadReadingContent({
      ...options(),
      readPendingProgress: pending,
    });
    expect(pending.mock.calls[0][0]).toEqual({
      source_type: "epub",
      source_id: canonical,
    });
    expect(result.article.metadata.resume_anchor).toEqual({
      kind: "sentence",
      index: 7,
    });
  });
  it("keeps an eligible core published when live state fails", async () => {
    await seed();
    liveRequest.mockResolvedValueOnce(new Response(null, { status: 503 }));
    const onCore = vi.fn();
    await expect(
      loadReadingContent({ ...options(), onCore }),
    ).rejects.toMatchObject({ code: "unavailable" });
    expect(onCore.mock.calls[0][0].data.title).toBe("Saved chapter");
  });
  it("does not treat failed pending storage as an empty cursor", async () => {
    await expect(
      loadReadingContent({
        ...options(),
        readPendingProgress: async () => {
          throw new Error("disk unavailable");
        },
      }),
    ).rejects.toMatchObject({ code: "unavailable" });
  });
  it("rejects and invalidates access denial, even when another branch is held", async () => {
    const held = deferred<Response>();
    coreRequest.mockReturnValueOnce(held.promise);
    liveRequest.mockResolvedValueOnce(new Response(null, { status: 403 }));
    const changes: unknown[] = [];
    cache.subscribe((change) => {
      changes.push(change);
    });
    const onCore = vi.fn();
    await expect(
      loadReadingContent({ ...options(), onCore }),
    ).rejects.toMatchObject({ code: "forbidden" });
    held.resolve(Response.json(core()));
    await Promise.resolve();
    expect(onCore).not.toHaveBeenCalled();
    expect(changes).toContainEqual(
      expect.objectContaining({ kind: "denied", reason: "forbidden" }),
    );
  });
  it("repairs mismatched revisions before returning state", async () => {
    await seed();
    liveRequest.mockImplementation(async () =>
      Response.json(state(nextRevision)),
    );
    coreRequest.mockImplementation(async () =>
      Response.json(core(nextRevision)),
    );
    const result = await loadReadingContent(options());
    expect(result.article.core_revision).toBe(nextRevision);
    expect(coreRequest).toHaveBeenCalledTimes(2);
    expect(liveRequest).toHaveBeenCalledTimes(2);
  });
  it("stops after bounded mismatched generations", async () => {
    liveRequest.mockImplementation(async () =>
      Response.json(state(nextRevision)),
    );
    await expect(loadReadingContent(options())).rejects.toMatchObject({
      code: "unavailable",
    });
    expect(coreRequest).toHaveBeenCalledTimes(3);
    expect(liveRequest).toHaveBeenCalledTimes(3);
  });
  it.each([200, 403])(
    "rejects a late state response after A to B to A without denying the new admission (%s)",
    async (status) => {
      const held = deferred<Response>();
      liveRequest.mockReturnValueOnce(held.promise);
      const onCore = vi.fn();
      const loading = loadReadingContent({ ...options(), onCore });
      const failure = expect(loading).rejects.toMatchObject({
        code: "obsolete",
      });
      await vi.waitFor(() => expect(onCore).toHaveBeenCalled());
      const previous = cache.getScope();
      cache.setScope("scope-b");
      cache.setScope(previous);
      const changes: string[] = [];
      const unsubscribe = cache.subscribe((change) =>
        changes.push(change.kind),
      );
      held.resolve(
        status === 200
          ? Response.json(state())
          : new Response(null, { status }),
      );
      await failure;
      expect(changes).not.toContain("denied");
      expect(cache.getScope()).toBe(previous);
      unsubscribe();
    },
  );
  it("does not publish a delayed result after the account scope changes", async () => {
    const body = deferred<Response>();
    coreRequest.mockReturnValueOnce(body.promise);
    const onCore = vi.fn(),
      result = loadReadingContent({ ...options(), onCore });
    await vi.waitFor(() => expect(coreRequest).toHaveBeenCalled());
    cache.setScope("scope-b");
    body.resolve(Response.json(core()));
    await expect(result).rejects.toMatchObject({ code: "obsolete" });
    expect(onCore).not.toHaveBeenCalled();
  });
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  apiGet,
  ApiError,
  authService,
  contentProgressApi,
  type LearningSnapshot,
} from "@noquitlingo/api";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { createCacheScope } from "../clientCache/identity";
import { chapterContentKey } from "../clientCache/localRetention";
import type { ReadingCore } from "../clientCache/resources/readingCore";
import { CacheReadError } from "../clientCache/errors";
import { bindLocalDataRuntime } from "../localData/runtime";
import { createLocalSqliteFixture } from "../localData/testing/sqliteFixture";
import { registerLearning } from "../localData/features/learning";
import * as platform from "../platform/adapter";
import { createReadingProgressBinding } from "./readingProgressBinding";
import {
  createReadingBookmarkController,
  readingBookmarkIdentity,
} from "./readingBookmarkController";
import type { ReadingProgressStorage } from "./readingProgressOutbox";
import { loadSentenceStudyContent } from "./loadSentenceStudyContent";

vi.mock("@noquitlingo/api", async (original) => ({
  ...(await original<typeof import("@noquitlingo/api")>()),
  apiGet: vi.fn(),
}));
const scope = createCacheScope("https://loader.test", "a"),
  otherScope = createCacheScope("https://loader.test", "b"),
  id = "epub:loader-book@u3:0",
  revision = "a".repeat(64);
const core = {
  requested_source_id: id,
  id,
  source_type: "epub" as const,
  core_revision: revision,
  title: "A factual prepared chapter",
  full_text: "One. Two.",
  sentence_count: 2,
  sentences: [
    { index: 0, text: "One." },
    { index: 1, text: "Two." },
  ],
  blocks: [
    {
      type: "paragraph" as const,
      text: "One. Two.",
      sentences: ["One.", "Two."],
    },
  ],
  metadata: { artifact_key: revision, document_revision: revision },
};
const snapshot: LearningSnapshot = {
  protocol_version: 3,
  learning_language: "en",
  domain: "study",
  target: id,
  content_revision: revision,
  basis: `sha256:${"b".repeat(64)}`,
  data: {
    source_type: "epub",
    sentence_total: 2,
    progress: {
      source_id: id,
      studied_count: 1,
      clear_count: 1,
      unclear_count: 0,
      current_index: 1,
    },
    studied_indexes: [0],
    studied_responses: { "0": "clear" },
    highlights: {
      source_id: id,
      word_clicks: [],
      phrase_clicks: [],
      unclear_sentences: [],
      studied_count: 1,
      clear_count: 1,
    },
  },
};
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close());
  vi.restoreAllMocks();
  vi.mocked(apiGet).mockReset();
});

async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "study-loader-"));
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const business = await createLocalSqliteFixture(
    join(directory, "client-data.sqlite"),
  );
  cleanup.push(() => business.close());
  const cache = new ClientReadCache(createMemoryCacheStorage());
  cleanup.push(() => cache.dispose());
  const previousScope = authService.getSessionScope();
  authService.setSessionScope(scope);
  cleanup.push(() => authService.setSessionScope(previousScope));
  cache.setScope(scope);
  const runtime = bindLocalDataRuntime(cache, async () => business.storage);
  runtime.setAvailable(false);
  await runtime.context();
  const removeRecipes: Array<() => void> = [];
  const registerRecipe = runtime.registerRecipe.bind(runtime);
  vi.spyOn(runtime, "registerRecipe").mockImplementation((recipe) => {
    const remove = registerRecipe(recipe);
    removeRecipes.push(remove);
    return remove;
  });
  cleanup.push(() => runtime.dispose(), registerLearning(runtime));
  // Exercise foreground preparation, not unrelated scheduled queue acquisition.
  // Public recipe disposal leaves the actual read/command owner unchanged.
  removeRecipes.forEach((remove) => remove());
  runtime.setAvailable(true);
  // The real prepared owner ingests the ordinary bounded API response; no hook
  // result or private Subject/Query/IndexedDB record is manufactured here.
  vi.mocked(apiGet).mockImplementation(async (path) => {
    expect(path).toBe(
      `/api/learning/local/prepare/study/${encodeURIComponent(id)}`,
    );
    return structuredClone(snapshot);
  });
  const request = vi.fn(async (path: string, init?: RequestInit) => {
    const url = new URL(path, "https://loader.test");
    expect(url.pathname).toBe("/api/content/reading/core");
    expect(url.searchParams.get("source_id")).toBe(id);
    expect(url.searchParams.get("include_sentences")).toBe("true");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    return Response.json(core, {
      headers: {
        "X-NoQuitLingo-Local-Retention": "v1",
        "X-NoQuitLingo-Content-Key": chapterContentKey(id, true),
        "X-NoQuitLingo-Content-Revision": revision,
        ETag: `"${revision}"`,
        "Cache-Control": "private, max-age=0",
      },
    });
  });
  const remote = vi
    .spyOn(contentProgressApi, "resolveReadingProgress")
    .mockImplementation(async (input) => ({
      requested_source_id: input.source_id,
      source_type: "epub",
      source_id: id,
      document_revision: revision,
      anchor: input.anchor,
      total: 2,
      content_version: revision,
      progress_version: "c".repeat(64),
      progress: {
        source_type: "epub",
        source_id: id,
        document_revision: revision,
        anchor: { kind: "sentence", index: 1 },
        updated_at: null,
        is_completed: false,
        progress_version: "c".repeat(64),
      },
    }));
  const send = vi
    .spyOn(contentProgressApi, "replayReadingProgress")
    .mockImplementation(async () => {
      throw new Error("A cold server bookmark must not produce a replay");
    });
  const rows = new Map<string, string>();
  const storage: ReadingProgressStorage = {
    getItem: vi.fn((key: string) => rows.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      rows.set(key, value);
    }),
    removeItem: vi.fn((key: string) => {
      rows.delete(key);
    }),
    readReadingProgressKeys: () => [...rows.keys()],
  };
  const adapter = vi
    .spyOn(platform, "getPlatformAdapter")
    .mockReturnValue(null);
  const caller = new AbortController(),
    admission = cache.getAdmission(),
    guard = authService.captureLocalAdmissionGuard();
  const binding = createReadingProgressBinding(
    scope,
    () =>
      guard() && !caller.signal.aborted && cache.getAdmission() === admission,
  );
  const bridges: Array<ReturnType<typeof createReadingBookmarkController>> = [];
  const factory = vi.fn(async (value: ReadingCore) => {
    const bridge = createReadingBookmarkController({
      storage,
      binding,
      identity: readingBookmarkIdentity(value),
      signal: caller.signal,
    });
    vi.spyOn(bridge, "dispose");
    vi.spyOn(bridge, "open");
    bridges.push(bridge);
    return bridge;
  });
  cleanup.push(() => bridges.forEach((bridge) => bridge.dispose()));
  const load = (
    supplied = true,
    options: Pick<
      Parameters<typeof loadSentenceStudyContent>[0],
      "forcePreparation" | "retainBookmark"
    > = {},
  ) =>
    loadSentenceStudyContent({
      cache,
      request,
      sourceId: id,
      locale: "en-US",
      signal: caller.signal,
      ...(supplied ? { createBookmark: factory } : {}),
      ...options,
    });
  return {
    business,
    cache,
    request,
    remote,
    send,
    rows,
    storage,
    adapter,
    caller,
    factory,
    bridges,
    load,
  };
}

describe("Sentence Study supplied canonical bookmark owner", () => {
  it("uses actual supplied storage without a Web platform adapter, prepares factual counters and disposes the bridge", async () => {
    const f = await fixture();
    const result = await f.load();
    expect(result.article.metadata.resume_anchor).toEqual({
      kind: "sentence",
      index: 1,
    });
    expect(result.progress).toEqual(snapshot.data.progress);
    expect(f.factory).toHaveBeenCalledOnce();
    expect(f.adapter).not.toHaveBeenCalled();
    expect(f.bridges[0].dispose).toHaveBeenCalledOnce();
    expect(f.remote.mock.calls[0][0]).toMatchObject({
      source_id: id,
      anchor: { kind: "sentence", index: 0 },
    });
    expect(f.send).not.toHaveBeenCalled();
    expect(await f.business.storage.operations(scope, 100)).toEqual([]);
    const saved = [...f.rows].find(([key]) =>
      key.includes(":reading-bookmark:v1:"),
    )!;
    expect(JSON.parse(saved[1])).toMatchObject({
      identity: { sourceId: id, documentRevision: revision },
      anchor: { index: 1 },
      pending: false,
    });
    const before = [...f.rows];
    await result.bookmark?.save({
      source_type: "epub",
      source_id: id,
      anchor: { kind: "sentence", index: 0 },
    });
    expect([...f.rows]).toEqual(before);
  });
  it("defaults to actual platform storage only without a supplied factory", async () => {
    const f = await fixture();
    f.adapter.mockReturnValue({
      storage: f.storage,
      visibility: { onVisibilityChange: () => () => {} },
    });
    const result = await f.load(false);
    expect(result.progress.current_index).toBe(1);
    expect(result.article.metadata.resume_anchor).toEqual({
      kind: "sentence",
      index: 1,
    });
    expect(f.adapter).toHaveBeenCalledOnce();
    expect(f.factory).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
  });
  it("preserves missing default storage as unavailable rather than inventing counters or another owner", async () => {
    const f = await fixture();
    await expect(f.load(false)).rejects.toMatchObject({ code: "unavailable" });
    expect(apiGet).not.toHaveBeenCalled();
    expect(f.remote).not.toHaveBeenCalled();
    expect(f.rows.size).toBe(0);
  });
  it("preserves a supplied owner factory denial and never falls back to platform storage", async () => {
    const f = await fixture();
    f.factory.mockRejectedValue(new CacheReadError("forbidden"));
    await expect(f.load()).rejects.toMatchObject({ code: "forbidden" });
    expect(f.adapter).not.toHaveBeenCalled();
    expect(apiGet).not.toHaveBeenCalled();
    expect(f.rows.size).toBe(0);
  });
  it("preserves a supplied local read failure and disposes without preparing zero history", async () => {
    const f = await fixture();
    vi.mocked(f.storage.getItem).mockImplementation(() => {
      throw new Error("Device storage unavailable");
    });
    await expect(f.load()).rejects.toMatchObject({ code: "unavailable" });
    expect(f.bridges[0].dispose).toHaveBeenCalled();
    expect(f.adapter).not.toHaveBeenCalled();
    expect(apiGet).not.toHaveBeenCalled();
    expect(f.rows.size).toBe(0);
  });
  it("disposes after preparation failure while preserving the already committed canonical bookmark", async () => {
    const f = await fixture();
    vi.mocked(apiGet).mockRejectedValue(new ApiError(503, "study_unavailable"));
    await expect(f.load()).rejects.toMatchObject({ code: "unavailable" });
    expect(f.bridges[0].dispose).toHaveBeenCalledOnce();
    const bookmark = [...f.rows].find(([key]) =>
      key.includes(":reading-bookmark:v1:"),
    )!;
    expect(JSON.parse(bookmark[1])).toMatchObject({
      anchor: { index: 1 },
      pending: false,
    });
    expect(f.send).not.toHaveBeenCalled();
    expect(await f.business.storage.operations(scope, 100)).toEqual([]);
  });
  it("forces only the explicit failed prepared acquisition, preserving the canonical bookmark and normal backoff", async () => {
    const f = await fixture();
    vi.mocked(apiGet).mockRejectedValueOnce(
      new ApiError(503, "study_unavailable"),
    );
    await expect(f.load()).rejects.toMatchObject({ code: "unavailable" });
    expect(apiGet).toHaveBeenCalledOnce();
    await expect(f.load()).rejects.toMatchObject({ code: "unavailable" });
    expect(apiGet).toHaveBeenCalledOnce();
    const result = await f.load(true, { forcePreparation: true });
    expect(apiGet).toHaveBeenCalledTimes(2);
    expect(result.progress).toEqual(snapshot.data.progress);
    expect(result.article.metadata.resume_anchor).toEqual({
      kind: "sentence",
      index: 1,
    });
    expect(f.send).not.toHaveBeenCalled();
    expect(await f.business.storage.operations(scope, 100)).toEqual([]);
  });
  it("hands off the exact supplied initialized controller and preserves failed local writes for Retry", async () => {
    const f = await fixture();
    const result = await f.load(true, { retainBookmark: true });
    const bookmark = result.bookmark!;
    expect(bookmark).toBe(f.bridges[0]);
    expect(f.bridges[0].dispose).not.toHaveBeenCalled();
    expect(f.remote).toHaveBeenCalledOnce();
    const before = [...f.rows];
    const write = vi.mocked(f.storage.setItem).getMockImplementation()!;
    vi.mocked(f.storage.setItem).mockImplementation((key, raw) => {
      if (key.includes(":reading-bookmark:v1:") && JSON.parse(raw).pending)
        throw new Error("Device storage full");
      return write(key, raw);
    });
    await bookmark.save({
      source_type: "epub",
      source_id: id,
      anchor: { kind: "sentence", index: 0 },
    });
    expect(bookmark.getSnapshot().localFailure).toBe(true);
    expect([...f.rows]).toEqual(before);
    vi.mocked(f.storage.setItem).mockImplementation(write);
    await bookmark.retryLocal();
    expect(bookmark.getSnapshot().localFailure).toBe(false);
    const raw = [...f.rows].find(([key]) =>
      key.includes(":reading-bookmark:v1:"),
    )![1];
    expect(JSON.parse(raw)).toMatchObject({
      anchor: { index: 0 },
      pending: true,
    });
    expect(f.send).not.toHaveBeenCalled();
  });
  it("does not accept a delayed disk commit and cold reopens the actually committed canonical head", async () => {
    const f = await fixture();
    const result = await f.load(true, { retainBookmark: true });
    const held = deferred(),
      entered = deferred();
    const write = vi.mocked(f.storage.setItem).getMockImplementation()!;
    const before = [...f.rows];
    vi.mocked(f.storage.setItem).mockImplementation(async (key, raw) => {
      if (key.includes(":reading-bookmark:v1:") && JSON.parse(raw).pending) {
        entered.resolve();
        await held.promise;
      }
      return write(key, raw);
    });
    let accepted = false;
    const saving = result
      .bookmark!.save({
        source_type: "epub",
        source_id: id,
        anchor: { kind: "sentence", index: 0 },
      })
      .then(() => {
        accepted = true;
      });
    await entered.promise;
    expect(accepted).toBe(false);
    expect([...f.rows]).toEqual(before);
    held.resolve();
    await saving;
    expect(accepted).toBe(true);
    expect(result.bookmark!.getSnapshot().localFailure).toBe(false);
    result.bookmark!.dispose();
    vi.mocked(f.storage.setItem).mockImplementation(write);
    const reopened = await f.load();
    expect(reopened.article.metadata.resume_anchor).toEqual({
      kind: "sentence",
      index: 0,
    });
    expect(
      JSON.parse(
        [...f.rows].find(([key]) => key.includes(":reading-bookmark:v1:"))![1],
      ),
    ).toMatchObject({ anchor: { index: 0 }, pending: true });
  });
  it.each(["cache-aba", "auth-aba"] as const)(
    "keeps a handed-off controller fenced after %s",
    async (kind) => {
      const f = await fixture();
      const result = await f.load(true, { retainBookmark: true });
      const before = [...f.rows];
      f.remote.mockClear();
      if (kind === "cache-aba") {
        f.cache.setScope(otherScope);
        f.cache.setScope(scope);
      } else {
        authService.setSessionScope(otherScope);
        authService.setSessionScope(scope);
      }
      await result.bookmark!.save({
        source_type: "epub",
        source_id: id,
        anchor: { kind: "sentence", index: 0 },
      });
      await result.bookmark!.sync();
      expect([...f.rows]).toEqual(before);
      expect(f.remote).not.toHaveBeenCalled();
      expect(f.send).not.toHaveBeenCalled();
    },
  );
  it.each(["cache-aba", "auth-aba", "caller-abort"] as const)(
    "disposes a late supplied factory without opening it after %s",
    async (kind) => {
      const f = await fixture(),
        held = deferred(),
        entered = deferred();
      const create = f.factory.getMockImplementation()!;
      f.factory.mockImplementation(async (value) => {
        const bridge = await create(value);
        entered.resolve();
        await held.promise;
        return bridge;
      });
      const loading = f.load();
      const failure = expect(loading).rejects.toMatchObject({
        code: "obsolete",
      });
      await entered.promise;
      if (kind === "cache-aba") {
        f.cache.setScope(otherScope);
        f.cache.setScope(scope);
      } else if (kind === "auth-aba") {
        authService.setSessionScope(otherScope);
        authService.setSessionScope(scope);
      } else f.caller.abort();
      held.resolve();
      await failure;
      expect(f.bridges[0].dispose).toHaveBeenCalledOnce();
      expect(f.bridges[0].open).not.toHaveBeenCalled();
      expect(f.remote).not.toHaveBeenCalled();
      expect(apiGet).not.toHaveBeenCalled();
      expect(f.rows.size).toBe(0);
    },
  );
});

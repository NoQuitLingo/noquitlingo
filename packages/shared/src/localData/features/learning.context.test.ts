import { afterEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import {
  apiGet,
  apiPost,
  ApiError,
  authService,
  getLocalLearningAccess,
  type LearningSnapshot,
} from "@noquitlingo/api";
import { ClientReadCache } from "../../clientCache/clientReadCache";
import { createCacheKey, createCacheScope } from "../../clientCache/identity";
import { chapterContentKey } from "../../clientCache/localRetention";
import { readingCoreResource } from "../../clientCache/resources/readingCore";
import {
  createSqliteCacheStorage,
  type CacheSqlConnection,
  type CacheSqlDatabase,
} from "../../clientCache/sqliteStorage";
import type { ClientCacheStorage } from "../../clientCache/types";
import { createIndexedDbClientCache } from "../../../../../apps/web/src/lib/indexedDbClientCache";
import { createIndexedDbLocalDataStorage } from "../indexedDbStorage";
import { createSqliteLocalDataStorage } from "../sqliteStorage";
import { LocalDataRuntime } from "../runtime";
import type { LocalDataStorage, PreparationRecipe } from "../contracts";
import { learningSubjectResource, registerLearning } from "./learning";
import { readingMaterialCheckpoint } from "./readingMaterial";
import { localInputDigest } from "../identity";
import { projectedRecord } from "../records";

vi.mock("@noquitlingo/api", async (original) => ({
  ...(await original<typeof import("@noquitlingo/api")>()),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
}));
const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiPost).mockReset();
});
const scopeA = createCacheScope("https://sentence-context.test", "a");
const scopeB = createCacheScope("https://sentence-context.test", "b");
const sourceId = "epub:context-book:0",
  revision = "a".repeat(64);
const previous = "A previous surrounding thought.",
  target = "A careful learner checks context before answering.",
  next = "A final surrounding thought.";
type Context = {
  source_id: string | null;
  content_revision: string;
  sentence_index: number | null;
  locator_status: "exact" | "unavailable";
  target_sentence: string;
  previous_sentence: string | null;
  next_sentence: string | null;
  source_title: string | null;
  chapter_title: string | null;
};

async function fixture(adapter: "sqlite" | "indexeddb") {
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  vi.spyOn(authService, "captureLocalAdmissionGuard").mockReturnValue(
    () => true,
  );
  const directory =
    adapter === "sqlite"
      ? mkdtempSync(join(tmpdir(), "learning-context-"))
      : undefined;
  if (directory)
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const factory = new IDBFactory(),
    connections: IDBDatabase[] = [];
  const open = factory.open.bind(factory);
  vi.spyOn(factory, "open").mockImplementation((name, version) => {
    const request = open(name, version);
    request.addEventListener("success", () => connections.push(request.result));
    return request;
  });
  // Historical numeric context is restored from disk, never newly admitted.
  const snapshot = {
    protocol_version: 3,
    learning_language: "en",
    domain: "sentence",
    target: "501",
    basis: `sha256:${"b".repeat(64)}`,
    content_revision: revision,
    data: {
      eligible: true,
      item: {
        id: 501,
        source_id: sourceId,
        sentence_index: 1,
        sentence_text: target,
      },
    },
  };
  const core = {
    requested_source_id: sourceId,
    id: sourceId,
    source_type: "epub",
    core_revision: revision,
    title: "Factual chapter title",
    full_text: [previous, target, next].join(" "),
    sentence_count: 3,
    blocks: [
      {
        type: "heading",
        text: "Do not count this heading.",
        sentences: ["Not a paragraph sentence."],
      },
      { type: "paragraph", text: previous, sentences: [previous] },
      {
        type: "paragraph",
        text: `${target} ${next}`,
        sentences: [target, next],
      },
    ],
    sentences: [previous, target, next].map((text, index) => ({ text, index })),
    metadata: { artifact_key: revision, document_revision: revision },
  };
  let offline = false,
    status = 200;
  let beforeResponse: (() => Promise<void>) | undefined;
  const request = vi.fn(async (path: string, options: RequestInit) => {
    const url = new URL(path, "https://sentence-context.test");
    expect(url.pathname).toBe("/api/content/reading/core");
    expect(options.method ?? "GET").toBe("GET");
    expect(url.searchParams.get("source_id")).toBe(sourceId);
    expect(url.searchParams.get("include_sentences")).toBe("true");
    await beforeResponse?.();
    if (offline) throw new Error("fixture transport offline");
    if (status !== 200)
      return Response.json({ detail: "content_unavailable" }, { status });
    return Response.json(core, {
      headers: {
        "Cache-Control": "private, max-age=0",
        "X-NoQuitLingo-Local-Retention": "v1",
        "X-NoQuitLingo-Content-Key": chapterContentKey(sourceId, true),
        "X-NoQuitLingo-Content-Revision": core.core_revision,
        ETag: `"reading-core-v1-${core.core_revision}"`,
      },
    });
  });
  vi.mocked(apiGet).mockRejectedValue(new ApiError(503, "unavailable"));
  let runtime: LocalDataRuntime,
    cache: ClientReadCache,
    business: LocalDataStorage,
    content: ClientCacheStorage;
  let close = () => {},
    unbind = () => {};
  const recipes: PreparationRecipe[] = [];
  async function reopen() {
    unbind();
    runtime?.dispose();
    cache?.dispose();
    close();
    if (directory) {
      const databases: DatabaseSync[] = [];
      close = () =>
        databases.forEach((database) => {
          if (database.isOpen) database.close();
        });
      cleanup.push(close);
      const driver = (filename: string): CacheSqlDatabase => {
        const database = new DatabaseSync(join(directory, filename));
        databases.push(database);
        database.exec(
          "PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL;",
        );
        const connection: CacheSqlConnection = {
          async run(sql, values = []) {
            database.prepare(sql).run(...values);
          },
          async all<T>(sql: string, values = []) {
            return database.prepare(sql).all(...values) as T[];
          },
        };
        let tail: Promise<unknown> = Promise.resolve();
        const serial = <T>(work: () => Promise<T>) => {
          const task = tail.catch(() => undefined).then(work);
          tail = task;
          return task;
        };
        return {
          run: (sql, values) => serial(() => connection.run(sql, values)),
          all: <T>(
            sql: string,
            values?: Parameters<CacheSqlConnection["all"]>[1],
          ) => serial(() => connection.all<T>(sql, values)),
          transaction: (work) =>
            serial(async () => {
              database.exec("BEGIN IMMEDIATE");
              try {
                const value = await work(connection);
                database.exec("COMMIT");
                return value;
              } catch (error) {
                database.exec("ROLLBACK");
                throw error;
              }
            }),
        };
      };
      business = await createSqliteLocalDataStorage(
        driver("client-data.sqlite"),
      );
      content = await createSqliteCacheStorage(driver("client-content.sqlite"));
      for (const database of databases)
        expect(database.prepare("PRAGMA integrity_check").get()).toMatchObject({
          integrity_check: "ok",
        });
    } else {
      business = await createIndexedDbLocalDataStorage(factory);
      content = await createIndexedDbClientCache({ factory });
      const opened = connections.slice(-2);
      close = () => opened.forEach((database) => database.close());
    }
    cleanup.push(close);
    cache = new ClientReadCache(content);
    cache.setScope(scopeA);
    runtime = new LocalDataRuntime(async () => business);
    runtime.setAvailable(false);
    runtime.setScope(scopeA);
    await runtime.context();
    const currentRuntime = runtime,
      currentCache = cache;
    cleanup.push(
      () => currentRuntime.dispose(),
      () => currentCache.dispose(),
    );
    const register = runtime.registerRecipe.bind(runtime);
    recipes.length = 0;
    vi.spyOn(runtime, "registerRecipe").mockImplementation((recipe) => {
      recipes.push(recipe);
      return register(recipe);
    });
    unbind = registerLearning(runtime, { cache, request });
    cleanup.push(unbind);
  }
  await reopen();
  const resource = () =>
    readingCoreResource(request, {
      sourceId,
      includeSentences: true,
      locale: "en-US",
    });
  const context = (signal?: AbortSignal) =>
    getLocalLearningAccess()!.read<Context>(
      { type: "sentence.context", itemId: 501 },
      signal,
    );
  const acquire = async (failure?: "restricted") => {
    const retained = structuredClone(snapshot);
    await (
      await runtime.context()
    ).commit({
      origin: "remote",
      upserts: [
        projectedRecord(
          "review-items",
          `sentence:${localInputDigest("501")}`,
          {
            snapshot: retained,
            data: retained.data,
            head: null,
            preparedAt: 1,
            ...(failure ? { failure } : {}),
          },
          { parent: "sentence", revision },
        ),
      ],
    });
  };
  return {
    snapshot,
    core,
    request,
    reopen,
    acquire,
    context,
    recipes,
    resource,
    get runtime() {
      return runtime;
    },
    get cache() {
      return cache;
    },
    get business() {
      return business;
    },
    get content() {
      return content;
    },
    offline() {
      offline = true;
    },
    deny() {
      status = 403;
    },
    holdResponse(barrier: () => Promise<void>) {
      beforeResponse = barrier;
    },
  };
}

for (const adapter of ["sqlite", "indexeddb"] as const)
  describe(`factual prepared Sentence context on ${adapter}`, () => {
    it("acquires paragraph neighbors through the real owner, closes/reopens both stores and restores offline without extra writes", async () => {
      const f = await fixture(adapter);
      await f.acquire();
      const expected: Context = {
        source_id: sourceId,
        content_revision: revision,
        sentence_index: 1,
        locator_status: "exact",
        target_sentence: target,
        previous_sentence: previous,
        next_sentence: next,
        source_title: null,
        chapter_title: "Factual chapter title",
      };
      await expect(f.context()).resolves.toEqual(expected);
      await f.cache.prefetch(f.resource(), {
        signal: new AbortController().signal,
      });
      const before = await f.content.read(
        scopeA,
        createCacheKey(f.resource()),
        Date.now(),
      );
      expect(before.entry?.retention?.kind).toBe("revision");
      await f.reopen();
      f.offline();
      const commit = vi.spyOn(f.business, "apply"),
        cacheCommit = vi.spyOn(f.content, "commit");
      const reads = f.request.mock.calls.length;
      await expect(f.context()).resolves.toEqual(expected);
      expect(f.request).toHaveBeenCalledTimes(reads);
      expect(commit).not.toHaveBeenCalled();
      expect(cacheCommit).not.toHaveBeenCalled();
      expect(
        (await f.content.read(scopeA, createCacheKey(f.resource()), Date.now()))
          .entry?.validatedAt,
      ).toBe(before.entry?.validatedAt);
      expect(await f.business.operations(scopeA, 100)).toEqual([]);
      expect(apiPost).not.toHaveBeenCalled();
    });
    it("keeps an unprepared offline subject honestly missing without acquiring arbitrary material", async () => {
      const f = await fixture(adapter);
      await expect(f.context()).rejects.toMatchObject({ code: "missing" });
      expect(f.request).not.toHaveBeenCalled();
      expect(apiGet).not.toHaveBeenCalled();
      expect(await f.business.operations(scopeA, 100)).toEqual([]);
    });
    it("prepares Reading target material through the bounded asset recipe before a closed-store offline restart", async () => {
      const f = await fixture(adapter);
      await f.acquire();
      const targetId = "00000000-0000-4000-8000-000000000501";
      vi.mocked(apiGet).mockResolvedValueOnce({
        protocol_version: 3,
        learning_language: "en",
        domain: "reading-target",
        target: targetId,
        basis: `sha256:${"b".repeat(64)}`,
        content_revision: revision,
        data: {
          cycle: 0,
          eligible: true,
          attempt: null,
          target: {
            learning_language: "en",
            id: targetId,
            source_id: sourceId,
            source_type: "epub",
            sentence_index: 1,
            sentence_text: target,
            kind: "sentence",
            text: target,
          },
        },
      } satisfies LearningSnapshot);
      await learningSubjectResource("reading-target", targetId).synchronize(
        await f.runtime.context(),
      );
      const recipe = f.recipes.find(
        (entry) => entry.id === "learning:reading-target-material",
      )!;
      await expect(recipe.run(await f.runtime.context())).resolves.toBe(true);
      await expect(recipe.run(await f.runtime.context())).resolves.toBe(false);
      expect(f.request).toHaveBeenCalledTimes(1);
      expect(
        await (
          await f.runtime.context()
        ).checkpoint(readingMaterialCheckpoint(sourceId, true)),
      ).toMatchObject({
        snapshot: revision,
        coverage: "complete",
        cursor: {
          sourceId,
          includeSentences: true,
          textReady: true,
          assetsReady: true,
        },
      });
      await f.reopen();
      f.offline();
      await expect(f.context()).resolves.toMatchObject({
        previous_sentence: previous,
        target_sentence: target,
        next_sentence: next,
      });
      expect(f.request).toHaveBeenCalledTimes(1);
    });
    it("restores much older retained text offline without renewing its validation timestamp", async () => {
      const f = await fixture(adapter);
      await f.acquire();
      await f.context();
      await f.cache.prefetch(f.resource(), {
        signal: new AbortController().signal,
      });
      const before = (
        await f.content.read(scopeA, createCacheKey(f.resource()), Date.now())
      ).entry!;
      vi.spyOn(Date, "now").mockReturnValue(
        before.validatedAt + 90 * 24 * 60 * 60 * 1000,
      );
      await f.reopen();
      f.offline();
      const reads = f.request.mock.calls.length;
      await expect(f.context()).resolves.toMatchObject({
        previous_sentence: previous,
        next_sentence: next,
      });
      expect(f.request).toHaveBeenCalledTimes(reads + 1);
      expect(
        (await f.content.read(scopeA, createCacheKey(f.resource()), Date.now()))
          .entry?.validatedAt,
      ).toBe(before.validatedAt);
    });
    it.each(["missing-source", "unsupported-source", "missing-index"] as const)(
      "does not invent neighbors for %s",
      async (kind) => {
        const f = await fixture(adapter);
        const item = f.snapshot.data.item as Record<string, unknown>;
        if (kind === "missing-source") delete item.source_id;
        if (kind === "unsupported-source") item.source_id = "podcast:501";
        if (kind === "missing-index") delete item.sentence_index;
        await f.acquire();
        await expect(f.context()).resolves.toEqual({
          source_id:
            kind === "missing-source"
              ? null
              : kind === "unsupported-source"
                ? "podcast:501"
                : sourceId,
          content_revision: revision,
          sentence_index: null,
          locator_status: "unavailable",
          target_sentence: target,
          previous_sentence: null,
          next_sentence: null,
          source_title: null,
          chapter_title: null,
        });
        expect(f.request).not.toHaveBeenCalled();
      },
    );
    it.each(["unique", "duplicate", "absent"] as const)(
      "uses factual %s text matching only after an index mismatch",
      async (kind) => {
        const f = await fixture(adapter);
        (f.snapshot.data.item as Record<string, unknown>).sentence_index = 99;
        if (kind === "absent")
          (f.snapshot.data.item as Record<string, unknown>).sentence_text =
            "A missing original target.";
        if (kind === "duplicate") {
          const sentences = [previous, target, target, next];
          f.core.blocks = [
            { type: "paragraph", text: sentences.join(" "), sentences },
          ];
          f.core.sentences = sentences.map((text, index) => ({ text, index }));
          f.core.sentence_count = 4;
        }
        await f.acquire();
        await expect(f.context()).resolves.toMatchObject({
          source_id: sourceId,
          content_revision: revision,
          sentence_index: kind === "unique" ? 1 : null,
          locator_status: kind === "unique" ? "exact" : "unavailable",
          target_sentence:
            kind === "absent" ? "A missing original target." : target,
          previous_sentence: kind === "unique" ? previous : null,
          next_sentence: kind === "unique" ? next : null,
          chapter_title: "Factual chapter title",
        });
      },
    );
    it("uses the exact indexed duplicate and reports actual source/chapter titles", async () => {
      const f = await fixture(adapter);
      const sentences = [target, previous, target, next];
      Object.assign(f.snapshot.data.item as object, {
        sentence_index: 2,
        source_title: "A factual prepared book title",
        chapter_title: "Old display title",
      });
      f.core.blocks = [
        { type: "paragraph", text: sentences.join(" "), sentences },
      ];
      f.core.sentences = sentences.map((text, index) => ({ text, index }));
      f.core.sentence_count = 4;
      await f.acquire();
      await expect(f.context()).resolves.toEqual({
        source_id: sourceId,
        content_revision: revision,
        sentence_index: 2,
        locator_status: "exact",
        target_sentence: target,
        previous_sentence: previous,
        next_sentence: next,
        source_title: "A factual prepared book title",
        chapter_title: "Factual chapter title",
      });
    });
    it.each(["revision", "document-revision", "canonical-source"] as const)(
      "rejects %s replacement instead of rebinding frozen context",
      async (kind) => {
        const f = await fixture(adapter);
        if (kind === "revision") {
          f.core.core_revision = "c".repeat(64);
          f.core.metadata.artifact_key = f.core.core_revision;
          f.core.metadata.document_revision = f.core.core_revision;
        }
        if (kind === "document-revision")
          f.core.metadata.document_revision = "c".repeat(64);
        if (kind === "canonical-source") f.core.id = "epub:another-document:0";
        await f.acquire();
        await expect(f.context()).rejects.toMatchObject({ code: "conflict" });
        expect(await f.business.operations(scopeA, 100)).toEqual([]);
      },
    );
    it("honors material denial and cannot resurrect context from disk after reopening offline", async () => {
      const f = await fixture(adapter);
      await f.acquire();
      await f.context();
      await f.cache.prefetch(f.resource(), {
        signal: new AbortController().signal,
      });
      await f.cache.refresh(["reading-core"]);
      f.deny();
      await expect(f.context()).rejects.toMatchObject({ code: "forbidden" });
      expect(
        (await f.content.read(scopeA, createCacheKey(f.resource()), Date.now()))
          .entry,
      ).toBeNull();
      await f.reopen();
      f.offline();
      await expect(f.context()).rejects.toMatchObject({ code: "unavailable" });
    });
    it("honors a restricted historical subject without reading unrelated cached chapter text", async () => {
      const f = await fixture(adapter);
      await f.acquire();
      await f.acquire("restricted");
      await expect(f.context()).rejects.toMatchObject({ code: "restricted" });
      expect(f.request).not.toHaveBeenCalled();
    });
    it.each([
      "runtime-aba",
      "cache-aba",
      "caller-abort",
      "auth-retirement",
    ] as const)("fences a late response after %s", async (kind) => {
      const f = await fixture(adapter);
      await f.acquire();
      let release!: () => void, entered!: () => void;
      const held = new Promise<void>((resolve) => {
          release = resolve;
        }),
        started = new Promise<void>((resolve) => {
          entered = resolve;
        });
      f.holdResponse(async () => {
        entered();
        await held;
      });
      let admitted = true;
      vi.mocked(authService.captureLocalAdmissionGuard).mockReturnValue(
        () => admitted,
      );
      const controller = new AbortController(),
        pending = f.context(controller.signal);
      await started;
      const rejected = expect(pending).rejects.toMatchObject({
        code: "retired",
      });
      if (kind === "runtime-aba") {
        f.runtime.setScope(scopeB);
        f.runtime.setScope(scopeA);
      }
      if (kind === "cache-aba") {
        f.cache.setScope(scopeB);
        f.cache.setScope(scopeA);
      }
      if (kind === "caller-abort") controller.abort();
      if (kind === "auth-retirement") admitted = false;
      release();
      await rejected;
      expect(await f.business.operations(scopeA, 100)).toEqual([]);
    });
  });

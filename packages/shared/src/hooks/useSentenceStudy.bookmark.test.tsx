// @vitest-environment jsdom
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  apiGet,
  apiPost,
  authService,
  contentProgressApi,
  sentenceStudyApi,
  type ContentProgressResponse,
  type LearningCommand,
  type ReadingProgressResolution,
} from "@lumoralingo/api";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createCacheKey, createCacheScope } from "../clientCache/identity";
import { chapterContentKey } from "../clientCache/localRetention";
import { readingCoreResource } from "../clientCache/resources/readingCore";
import {
  createSqliteCacheStorage,
  type CacheSqlConnection,
  type CacheSqlDatabase,
} from "../clientCache/sqliteStorage";
import { bindLocalDataRuntime } from "../localData/runtime";
import {
  createLocalSqliteFixture,
  DatabaseSync,
} from "../localData/testing/sqliteFixture";
import { registerActivityCommands } from "../localData/features/activity";
import {
  learningSubjectResource,
  registerLearning,
} from "../localData/features/learning";
import { LocalDataError } from "../localData/contracts";
import { CacheReadError } from "../clientCache/errors";
import {
  navigationContinueLocalResource,
  registerNavigationPreparation,
} from "../localData/features/navigation";
import { rememberActiveReading } from "../localData/features/reading";
import { setPlatformAdapter } from "../platform/adapter";
import {
  loadSentenceStudyContent,
  type SentenceStudyReadyContent,
} from "../utils/loadSentenceStudyContent";
import { createReadingProgressBinding } from "../utils/readingProgressBinding";
import {
  acknowledgeReadingBookmark,
  observeReadingBookmark,
  readReadingBookmark,
  stageReadingBookmark,
  type ReadingBookmarkOwner,
} from "../utils/readingBookmarkStore";
import {
  createReadingBookmarkController,
  readingBookmarkIdentity,
} from "../utils/readingBookmarkController";
import { ReadingBookmarkLocalFailure } from "../utils/readingBookmarkSync";
import {
  readReadingProgressOutbox,
  type ReadingProgressStorage,
} from "../utils/readingProgressOutbox";
import { createReadingProgressWriter } from "../utils/readingProgressWriter";
import { useSentenceStudy } from "./useSentenceStudy";

vi.mock("@lumoralingo/api", async (original) => {
  const actual = await original<typeof import("@lumoralingo/api")>();
  return {
    ...actual,
    apiGet: vi.fn(),
    apiPost: vi.fn(),
    contentProgressApi: {
      ...actual.contentProgressApi,
      resolveReadingProgress: vi.fn(),
      replayReadingProgress: vi.fn(),
      putProgress: vi.fn(),
    },
    sentenceStudyApi: {
      ...actual.sentenceStudyApi,
      detectCollocations: vi.fn(async () => ({ collocations: [] })),
    },
  };
});

const id = "epub:managed-lake@u8:1";
const scope = createCacheScope("https://study.test", "a");
const revision = "a".repeat(64),
  documentRevision = revision;
const sentences = Array.from(
  { length: 24 },
  (_, index) => `Lake sentence ${index + 1}.`,
);
const core = {
  requested_source_id: id,
  id,
  source_type: "epub" as const,
  core_revision: revision,
  title: "Lake",
  full_text: sentences.join(" "),
  sentence_count: sentences.length,
  sentences: sentences.map((text, index) => ({ text, index })),
  blocks: [
    {
      type: "paragraph" as const,
      white_space: "normal" as const,
      text: sentences.join(" "),
      sentences,
    },
  ],
  metadata: {
    artifact_key: documentRevision,
    capabilities: { supports_sentence_study: true },
  },
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** Same atomic per-key durability contract as MMKV, backed by a real file so
 * a new adapter/connection cannot inherit a JavaScript Map after cold entry. */
function openBookmarkStorage(filename: string) {
  const db = new DatabaseSync(filename);
  db.exec(
    "PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL; CREATE TABLE IF NOT EXISTS bookmarks (key TEXT PRIMARY KEY, raw TEXT NOT NULL)",
  );
  const storage: ReadingProgressStorage = {
    getItem: vi.fn(
      (key: string) =>
        (
          db.prepare("SELECT raw FROM bookmarks WHERE key = ?").get(key) as
            { raw: string } | undefined
        )?.raw ?? null,
    ),
    setItem: (key: string, raw: string) => {
      db.prepare(
        "INSERT INTO bookmarks VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET raw = excluded.raw",
      ).run(key, raw);
    },
    removeItem: vi.fn((key: string) => {
      db.prepare("DELETE FROM bookmarks WHERE key = ?").run(key);
    }),
    readReadingProgressKeys: () =>
      (db.prepare("SELECT key FROM bookmarks").all() as { key: string }[]).map(
        (row) => row.key,
      ),
  };
  return { storage, close: () => db.close() };
}

async function openContentStorage(filename: string) {
  const db = new DatabaseSync(filename);
  const connection: CacheSqlConnection = {
    async run(query, values = []) {
      db.prepare(query).run(...values);
    },
    async all<T>(query: string, values = []) {
      return db.prepare(query).all(...values) as T[];
    },
  };
  let tail: Promise<unknown> = Promise.resolve();
  function serial<T>(work: () => Promise<T>): Promise<T> {
    const result = tail.catch(() => undefined).then(work);
    tail = result;
    return result;
  }
  const database: CacheSqlDatabase = {
    run: (query, values) => serial(() => connection.run(query, values)),
    all: <T,>(
      query: string,
      values?: Parameters<CacheSqlConnection["all"]>[1],
    ) => serial(() => connection.all<T>(query, values)),
    transaction: (work) =>
      serial(async () => {
        db.exec("BEGIN IMMEDIATE");
        try {
          const result = await work(connection);
          db.exec("COMMIT");
          return result;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      }),
  };
  return {
    storage: await createSqliteCacheStorage(database),
    async close() {
      await tail;
      db.close();
    },
  };
}

let directory: string;
let business: Awaited<ReturnType<typeof createLocalSqliteFixture>>;
let bookmarks: ReturnType<typeof openBookmarkStorage>;
let contentStore: Awaited<ReturnType<typeof openContentStorage>>;
let cache: ClientReadCache;
let runtime: ReturnType<typeof bindLocalDataRuntime>;
let unregister: (() => void)[];
let online: boolean;
const request = vi.fn(async (path: string) => {
  if (!online) throw new Error("offline");
  if (!path.startsWith("/api/content/reading/core?"))
    throw new Error("Unexpected private state request");
  return Response.json(core, {
    headers: {
      "X-Lumora-Local-Retention": "v1",
      "X-Lumora-Content-Key": chapterContentKey(id, true),
      "X-Lumora-Content-Revision": revision,
      ETag: `"${revision}"`,
      "Cache-Control": "private, max-age=0",
    },
  });
});
async function start() {
  business = await createLocalSqliteFixture(join(directory, "learning.sqlite"));
  bookmarks = openBookmarkStorage(join(directory, "bookmarks.sqlite"));
  contentStore = await openContentStorage(join(directory, "content.sqlite"));
  cache = new ClientReadCache(contentStore.storage);
  authService.setSessionScope(scope);
  cache.setScope(scope);
  runtime = bindLocalDataRuntime(cache, async () => business.storage);
  runtime.setAvailable(false);
  await runtime.context();
  unregister = [registerLearning(runtime), registerActivityCommands(runtime)];
  setPlatformAdapter({
    storage: bookmarks.storage,
    visibility: { onVisibilityChange: () => () => {} },
  });
}
async function stop() {
  cleanup();
  unregister.forEach((remove) => remove());
  runtime.dispose();
  cache.dispose();
  // Drain accepted short writes before closing physical connections.
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await contentStore.close();
  business.close();
  bookmarks.close();
}
function owner(): ReadingBookmarkOwner {
  return {
    storage: bookmarks.storage,
    binding: createReadingProgressBinding(
      scope,
      authService.captureLocalAdmissionGuard(),
    ),
    identity: readingBookmarkIdentity(
      core as SentenceStudyReadyContent["core"],
    ),
    signal: new AbortController().signal,
  };
}
const loadContent = () =>
  loadSentenceStudyContent({
    cache,
    request,
    sourceId: id,
    locale: "en-US",
    signal: new AbortController().signal,
  });
function mountReady(content: SentenceStudyReadyContent) {
  const guard = authService.captureLocalAdmissionGuard();
  const admission = cache.getAdmission();
  const binding = createReadingProgressBinding(
    scope,
    () => guard() && admission === cache.getAdmission(),
  );
  return renderHook(() => useSentenceStudy(content, { binding }));
}
async function enter() {
  const hook = mountReady(await loadContent());
  await waitFor(() => expect(hook.result.current.view).toBe("STUDYING"));
  return hook;
}
async function learningProgress() {
  return (
    await learningSubjectResource("study", id).read(await runtime.context())
  ).data?.data.progress;
}
async function learningOperations() {
  return (await business.storage.operations(scope, 100)).filter(
    (operation) => operation.command === "learning.evidence",
  );
}
async function oldClear() {
  const saved = await sentenceStudyApi.recordLearning({
    learning_language: "en",
    source_type: "epub",
    source_id: id,
    content_revision: documentRevision,
    sentence_index: 0,
    sentence_text: sentences[0],
    initial_response: "clear",
    dwell_time_ms: 10,
    word_count: 3,
  });
  const old = createReadingProgressWriter({
    storage: bookmarks.storage,
    binding: owner().binding,
    send: (value, signal) => contentProgressApi.putProgress(value, { signal }),
  });
  await expect(
    old.save({
      source_type: "epub",
      source_id: id,
      anchor: { kind: "sentence", index: 1 },
    }),
  ).rejects.toThrow("offline");
  return {
    saved,
    pending: (await readReadingProgressOutbox(
      bookmarks.storage,
      owner().binding,
      "epub",
      id,
    ))!,
  };
}
function resolution(
  index: number,
  remote: number | null = null,
): ReadingProgressResolution {
  return {
    source_type: "epub",
    source_id: id,
    requested_source_id: id,
    document_revision: documentRevision,
    anchor: { kind: "sentence", index },
    total: 24,
    content_version: index.toString(16).padStart(64, "0"),
    progress_version: "d".repeat(64),
    progress: {
      source_type: "epub",
      source_id: id,
      anchor: remote === null ? null : { kind: "sentence", index: remote },
      updated_at: null,
      is_completed: false,
    },
  };
}
beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "study-bookmark-"));
  vi.clearAllMocks();
  online = true;
  vi.mocked(contentProgressApi.resolveReadingProgress).mockRejectedValue(
    new Error("offline"),
  );
  vi.mocked(contentProgressApi.replayReadingProgress).mockRejectedValue(
    new Error("offline"),
  );
  vi.mocked(contentProgressApi.putProgress).mockRejectedValue(
    new Error("offline"),
  );
  vi.mocked(apiPost).mockRejectedValue(new Error("offline"));
  vi.mocked(apiGet).mockImplementation(async (path) => {
    if (!online || !path.endsWith(`/study/${encodeURIComponent(id)}`))
      throw new Error("offline");
    return {
      protocol_version: 3,
      learning_language: "en",
      domain: "study",
      target: id,
      basis: `sha256:${"c".repeat(64)}`,
      content_revision: documentRevision,
      data: {
        sentence_total: 24,
        studied_indexes: [],
        studied_responses: {},
        progress: {
          source_id: id,
          current_index: 0,
          studied_count: 0,
          clear_count: 0,
          unclear_count: 0,
        },
        highlights: {
          source_id: id,
          word_clicks: [],
          phrase_clicks: [],
          unclear_sentences: [],
          studied_count: 0,
          clear_count: 0,
        },
      },
    } as never;
  });
  await start();
  await learningSubjectResource("study", id).synchronize(
    await runtime.context(),
  );
  const resource = readingCoreResource(request, {
    sourceId: id,
    locale: "en-US",
    includeSentences: true,
  });
  await cache.prefetch(resource, { signal: new AbortController().signal });
  expect(
    (
      await contentStore.storage.read(
        scope,
        createCacheKey(resource),
        Date.now(),
      )
    ).entry?.retention?.kind,
  ).toBe("revision");
  online = false;
});
afterEach(async () => {
  await stop();
  vi.restoreAllMocks();
  vi.useRealTimers();
  rmSync(directory, { recursive: true, force: true });
});

describe("Study canonical bookmark and committed learning integration", () => {
  it("commits offline CLEAR to the canonical bookmark and cold reopens exact sentence 2/24", async () => {
    const hook = await enter();
    expect(hook.result.current.currentSentence.text).toBe(sentences[0]);
    await act(async () => {
      expect(await hook.result.current.handleClear()).toBe(true);
    });
    expect(hook.result.current.currentIndex).toBe(1);
    expect((await readReadingBookmark(owner()))?.value.anchor).toEqual({
      kind: "sentence",
      index: 1,
    });
    expect(await learningProgress()).toMatchObject({
      current_index: 1,
      studied_count: 1,
      clear_count: 1,
    });
    expect(contentProgressApi.putProgress).not.toHaveBeenCalled();
    await stop();
    await start();
    const cold = await enter();
    expect(cold.result.current.currentIndex).toBe(1);
    expect(cold.result.current.currentSentence.text).toBe(sentences[1]);
    expect(cold.result.current.article.full_text).toBe(sentences.join(" "));
  });

  it("does not publish advancement while the canonical disk commit is still pending", async () => {
    const hook = await enter();
    const held = deferred<void>();
    const write = bookmarks.storage.setItem;
    vi.spyOn(bookmarks.storage, "setItem").mockImplementation(
      async (key, raw) => {
        if (key.includes(":reading-bookmark:")) await held.promise;
        await write(key, raw);
      },
    );
    let answering!: Promise<boolean>;
    await act(async () => {
      answering = hook.result.current.handleClear();
    });
    await waitFor(async () =>
      expect(await learningProgress()).toMatchObject({ studied_count: 1 }),
    );
    expect(hook.result.current.currentIndex).toBe(0);
    expect(hook.result.current.progress.studied_count).toBe(0);
    await act(async () => {
      held.resolve();
      await answering;
    });
    expect(hook.result.current.currentIndex).toBe(1);
  });

  it("migrates the original pending offline CLEAR/UNCLEAR journal before transport without duplicating evidence, including physical cold reopen", async () => {
    const original = await oldClear();
    await sentenceStudyApi.recordReviewEvidence({
      learning_language: "en",
      source_id: id,
      content_revision: documentRevision,
      sentence_index: 1,
      sentence_text: sentences[1],
      reason: "sentence_unclear",
      highlighted_items: [],
      difficulty_type: "meaning",
    });
    const evidence = await learningOperations();
    expect(evidence).toHaveLength(2);
    expect(await readReadingBookmark(owner())).toBeNull();
    await stop();
    await start();
    const seed = await loadContent();
    expect(seed.article.metadata).not.toHaveProperty("resume_anchor");
    expect(seed.progress).toMatchObject({
      source_id: id,
      current_index: 1,
      studied_count: 1,
    });
    vi.mocked(contentProgressApi.resolveReadingProgress).mockImplementation(
      async () => {
        // Initialization commits locally before the controller may synchronize.
        expect((await readReadingBookmark(owner()))?.value.anchor.index).toBe(
          1,
        );
        throw new Error("offline");
      },
    );
    const hook = mountReady(seed);
    await waitFor(() => expect(hook.result.current.view).toBe("STUDYING"));
    expect(hook.result.current.currentIndex).toBe(1);
    expect(hook.result.current.currentSentence.text).toBe(sentences[1]);
    expect(await learningOperations()).toEqual(evidence);
    expect(
      (
        await readReadingProgressOutbox(
          bookmarks.storage,
          owner().binding,
          "epub",
          id,
        )
      )?.raw,
    ).toBe(original.pending.raw);
    expect(apiPost).not.toHaveBeenCalled();
    expect(contentProgressApi.replayReadingProgress).not.toHaveBeenCalled();
    await stop();
    await start();
    const cold = await enter();
    expect(cold.result.current.currentIndex).toBe(1);
    expect(cold.result.current.currentSentence.text).toBe(sentences[1]);
    expect(await learningOperations()).toEqual(evidence);
    expect(
      (
        await readReadingProgressOutbox(
          bookmarks.storage,
          owner().binding,
          "epub",
          id,
        )
      )?.raw,
    ).toBe(original.pending.raw);
  });

  it("keeps an ordinary Reading backward zero authoritative over Study's already committed current_index 1", async () => {
    const study = await enter();
    await act(async () => {
      await study.result.current.handleClear();
    });
    study.unmount();
    const reading = createReadingBookmarkController(owner());
    await reading.open();
    await reading.save({
      source_type: "epub",
      source_id: id,
      document_revision: documentRevision,
      anchor: { kind: "sentence", index: 0 },
    });
    reading.dispose();
    const before = (await readReadingBookmark(owner()))!.raw;
    await stop();
    await start();
    const seed = await loadContent();
    expect(seed.article.metadata.resume_anchor).toEqual({
      kind: "sentence",
      index: 0,
    });
    expect(seed.progress.current_index).toBe(1);
    const cold = mountReady(seed);
    await waitFor(() => expect(cold.result.current.view).toBe("STUDYING"));
    expect(cold.result.current.currentIndex).toBe(0);
    expect(cold.result.current.progress).toMatchObject({
      current_index: 0,
      studied_count: 1,
    });
    expect((await readReadingBookmark(owner()))!.raw).toBe(before);
  });

  it("uses a concurrently created canonical zero rather than the absent seed's stale Study progress", async () => {
    await oldClear();
    const seed = await loadContent();
    expect(seed.article.metadata).not.toHaveProperty("resume_anchor");
    const reading = createReadingBookmarkController(owner());
    await reading.open();
    await reading.save({
      source_type: "epub",
      source_id: id,
      anchor: { kind: "sentence", index: 0 },
    });
    reading.dispose();
    const existing = (await readReadingBookmark(owner()))!;
    const hook = mountReady(seed);
    await waitFor(() => expect(hook.result.current.view).toBe("STUDYING"));
    expect(hook.result.current.currentIndex).toBe(0);
    expect((await readReadingBookmark(owner()))!.raw).toBe(existing.raw);
  });

  it("does not fabricate a canonical zero from absent/default Study progress", async () => {
    const write = vi.spyOn(bookmarks.storage, "setItem");
    const hook = await enter();
    expect(hook.result.current.currentIndex).toBe(0);
    expect(await readReadingBookmark(owner())).toBeNull();
    expect(
      write.mock.calls.filter(([key]) => key.includes(":reading-bookmark:")),
    ).toEqual([]);
    hook.unmount();
    expect(await readReadingBookmark(owner())).toBeNull();
  });

  it("retains accepted evidence on bookmark disk failure and retries only its navigation commit", async () => {
    const hook = await enter();
    const record = vi.spyOn(sentenceStudyApi, "recordLearning");
    const write = bookmarks.storage.setItem;
    const disk = vi
      .spyOn(bookmarks.storage, "setItem")
      .mockImplementation(() => {
        throw new Error("private disk path");
      });
    await act(async () => {
      await expect(hook.result.current.handleClear()).rejects.toBeInstanceOf(
        ReadingBookmarkLocalFailure,
      );
    });
    expect(hook.result.current.currentIndex).toBe(0);
    expect(hook.result.current.progress.studied_count).toBe(0);
    expect(await learningProgress()).toMatchObject({
      current_index: 1,
      studied_count: 1,
      clear_count: 1,
    });
    const evidence = await learningOperations();
    expect(evidence).toHaveLength(1);
    expect(await readReadingBookmark(owner())).toBeNull();
    disk.mockImplementation(write);
    await act(async () => {
      expect(await hook.result.current.handleClear()).toBe(true);
    });
    expect(record).toHaveBeenCalledOnce();
    expect(await learningOperations()).toEqual(evidence);
    expect(hook.result.current.currentIndex).toBe(1);
    expect(hook.result.current.progress).toMatchObject({
      current_index: 1,
      studied_count: 1,
      clear_count: 1,
    });
    expect((await readReadingBookmark(owner()))?.value.anchor.index).toBe(1);
    expect(contentProgressApi.putProgress).not.toHaveBeenCalled();
  });

  it("does not treat a read-only bookmark store as a successful Clear", async () => {
    const hook = await enter();
    const record = vi.spyOn(sentenceStudyApi, "recordLearning");
    bookmarks.storage.canCompareReadingProgress = () => false;
    await act(async () => {
      await expect(hook.result.current.handleClear()).rejects.toBeInstanceOf(
        ReadingBookmarkLocalFailure,
      );
    });
    const evidence = await learningOperations();
    expect(evidence).toHaveLength(1);
    expect(hook.result.current.currentIndex).toBe(0);
    bookmarks.storage.canCompareReadingProgress = () => true;
    expect(await readReadingBookmark(owner())).toBeNull();
    await act(async () => {
      expect(await hook.result.current.handleClear()).toBe(true);
    });
    expect(record).toHaveBeenCalledOnce();
    expect(await learningOperations()).toEqual(evidence);
    expect(hook.result.current.currentIndex).toBe(1);
  });

  it("rejects duplicate concurrent Clears and stale action closures after publication", async () => {
    const hook = await enter();
    const old = hook.result.current;
    const record = vi.spyOn(sentenceStudyApi, "recordLearning");
    await act(async () => {
      expect(await Promise.all([old.handleClear(), old.handleClear()])).toEqual(
        [true, false],
      );
    });
    expect(hook.result.current.currentIndex).toBe(1);
    expect(await old.handleClear()).toBe(false);
    expect(record).toHaveBeenCalledOnce();
    expect(await learningOperations()).toHaveLength(1);
  });

  it("preserves the original legacy journal when its absence-only canonical initialization cannot commit", async () => {
    const original = await oldClear();
    const evidence = await learningOperations();
    const seed = await loadContent();
    vi.mocked(contentProgressApi.resolveReadingProgress).mockClear();
    const token = vi.spyOn(authService, "getAccessToken");
    vi.spyOn(bookmarks.storage, "setItem").mockImplementation(() => {
      throw new Error("private filesystem diagnostic");
    });
    const hook = mountReady(seed);
    await waitFor(() => expect(hook.result.current.view).toBe("ERROR"));
    expect(hook.result.current.errorDescriptor).toEqual({
      id: "learning:sentenceStudy.errors.sessionUnavailableMessage",
    });
    expect(await learningOperations()).toEqual(evidence);
    expect(
      (
        await readReadingProgressOutbox(
          bookmarks.storage,
          owner().binding,
          "epub",
          id,
        )
      )?.raw,
    ).toBe(original.pending.raw);
    expect(await readReadingBookmark(owner())).toBeNull();
    expect(token).not.toHaveBeenCalled();
    expect(contentProgressApi.resolveReadingProgress).not.toHaveBeenCalled();
  });

  it("fences a held absence-only storage read across A-B-A before a fresh owner restores the original evidence", async () => {
    const original = await oldClear();
    const seed = await loadContent();
    const evidence = await learningOperations();
    const held = deferred<string | null>(),
      started = deferred<void>();
    const read = vi.mocked(bookmarks.storage.getItem).getMockImplementation()!;
    vi.mocked(bookmarks.storage.getItem).mockImplementationOnce(async () => {
      started.resolve();
      return held.promise;
    });
    const hook = mountReady(seed);
    await started.promise;
    const old = hook.result.current;
    const b = createCacheScope("https://study.test", "b");
    await act(async () => {
      authService.setSessionScope(b);
      cache.setScope(b);
      authService.setSessionScope(scope);
      cache.setScope(scope);
      hook.unmount();
      held.reject(new CacheReadError("obsolete"));
    });
    vi.mocked(bookmarks.storage.getItem).mockImplementation(read);
    await runtime.context();
    const fresh = await enter();
    expect(fresh.result.current.currentIndex).toBe(1);
    expect(fresh.result.current.errorDescriptor).toBeNull();
    expect(await old.handleClear()).toBe(false);
    expect(await learningOperations()).toEqual(evidence);
    expect(
      (
        await readReadingProgressOutbox(
          bookmarks.storage,
          owner().binding,
          "epub",
          id,
        )
      )?.raw,
    ).toBe(original.pending.raw);
    expect(await business.storage.operations(b, 100)).toEqual([]);
  });

  it("keeps a pending Clear's retry isolated from a new evidence edit and an old learning ACK", async () => {
    const hook = await enter();
    const write = bookmarks.storage.setItem;
    const disk = vi
      .spyOn(bookmarks.storage, "setItem")
      .mockImplementation(() => {
        throw new Error("disk unavailable");
      });
    const record = vi.spyOn(sentenceStudyApi, "recordLearning");
    await act(async () => {
      await expect(hook.result.current.handleClear()).rejects.toBeInstanceOf(
        ReadingBookmarkLocalFailure,
      );
    });
    const first = (await learningOperations())[0];
    const received = deferred<void>(),
      ack = deferred<unknown>();
    vi.mocked(apiPost).mockImplementationOnce(async () => {
      received.resolve();
      return (await ack.promise) as never;
    });
    runtime.setAvailable(true);
    const flushing = runtime.flush();
    await received.promise;
    runtime.setAvailable(false);
    await sentenceStudyApi.recordReviewEvidence({
      learning_language: "en",
      source_id: id,
      content_revision: documentRevision,
      sentence_index: 0,
      sentence_text: sentences[0],
      reason: "sentence_unclear",
      highlighted_items: ["lake"],
      difficulty_type: "meaning",
    });
    const edited = (
      await learningSubjectResource("study", id).read(await runtime.context())
    ).data!;
    const command = (first.payload as unknown as { command: LearningCommand })
      .command;
    ack.resolve({
      protocol_version: 3,
      learning_language: "en",
      operation_id: first.id,
      domain: "study",
      target: id,
      content_revision: documentRevision,
      command_type: command.type,
      basis: `sha256:${"e".repeat(64)}`,
      result: {
        learning_language: "en",
        progress: {
          source_id: id,
          current_index: 0,
          studied_count: 0,
          clear_count: 0,
          unclear_count: 0,
        },
        studied_indexes: [],
        studied_responses: {},
      },
    });
    await flushing;
    expect(
      (await learningSubjectResource("study", id).read(await runtime.context()))
        .data,
    ).toEqual(edited);
    const remaining = await learningOperations();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].id).not.toBe(first.id);
    disk.mockImplementation(write);
    await act(async () => {
      expect(await hook.result.current.handleClear()).toBe(true);
    });
    expect(record).toHaveBeenCalledOnce();
    expect(await learningOperations()).toEqual(remaining);
    expect(hook.result.current.progress).toMatchObject({
      studied_count: 1,
      clear_count: 1,
    });
    expect((await readReadingBookmark(owner()))?.value.anchor.index).toBe(1);
  });

  it("cannot overwrite the newer canonical Study bookmark with an older frozen Reading ACK", async () => {
    const hook = await enter();
    await act(async () => {
      await hook.result.current.handleClear();
    });
    const first = (await readReadingBookmark(owner()))!;
    const remote = resolution(1);
    const observed = await observeReadingBookmark(owner(), first, remote);
    const receipt = (await stageReadingBookmark(
      owner(),
      observed.bookmark!,
      remote,
    ))!;
    expect(receipt.request.anchor.index).toBe(1);
    await act(async () => {
      await hook.result.current.handleClear();
    });
    const newer = (await readReadingBookmark(owner()))!;
    const response: ContentProgressResponse = {
      source_type: "epub",
      source_id: id,
      anchor: { kind: "sentence", index: 1 },
      updated_at: null,
      progress_version: "e".repeat(64),
    };
    expect(await acknowledgeReadingBookmark(owner(), receipt, response)).toBe(
      true,
    );
    const durable = (await readReadingBookmark(owner()))!;
    expect(durable.value).toMatchObject({
      anchor: { index: 2 },
      writeId: newer.value.writeId,
      pending: true,
    });
    expect(hook.result.current.currentIndex).toBe(2);
    expect(await learningOperations()).toHaveLength(2);
    await stop();
    await start();
    const cold = await enter();
    expect(cold.result.current.currentIndex).toBe(2);
    expect(cold.result.current.currentSentence.text).toBe(sentences[2]);
  });

  it.each([new LocalDataError("retired"), new CacheReadError("obsolete")])(
    "fences an old admitted learning completion/error across A-B-A (%s) without new-owner cleanup writes",
    async (failure) => {
      const hook = await enter();
      const old = hook.result.current;
      const accepted = deferred<void>(),
        completion = deferred<void>();
      const real = sentenceStudyApi.recordLearning;
      const record = vi
        .spyOn(sentenceStudyApi, "recordLearning")
        .mockImplementation(async (input) => {
          const saved = await real(input);
          accepted.resolve();
          await completion.promise;
          return saved;
        });
      let answering!: Promise<boolean>;
      await act(async () => {
        answering = old.handleClear();
      });
      await accepted.promise;
      const evidence = await learningOperations();
      const b = createCacheScope("https://study.test", "b");
      await act(async () => {
        authService.setSessionScope(b);
        cache.setScope(b);
        authService.setSessionScope(scope);
        cache.setScope(scope);
        hook.unmount();
      });
      await runtime.context();
      await act(async () => {
        completion.reject(failure);
        expect(await answering).toBe(false);
      });
      record.mockRestore();
      expect(await readReadingBookmark(owner())).toBeNull();
      expect(await business.storage.operations(b, 100)).toEqual([]);
      const fresh = await enter();
      expect(fresh.result.current.currentIndex).toBe(1);
      expect(fresh.result.current.errorDescriptor).toBeNull();
      expect(await old.handleClear()).toBe(false);
      expect(await learningOperations()).toEqual(evidence);
      const beforeCleanup = (await readReadingBookmark(owner()))!.raw;
      fresh.unmount();
      expect((await readReadingBookmark(owner()))!.raw).toBe(beforeCleanup);
    },
  );

  it("projects both current and recent Study entries through the canonical Continue owner after disk reopen", async () => {
    unregister.push(
      registerNavigationPreparation(runtime, request, bookmarks.storage),
    );
    const hook = await enter();
    await act(async () => {
      await hook.result.current.handleClear();
    });
    await rememberActiveReading(
      core as SentenceStudyReadyContent["core"],
      scope,
    );
    const second = {
      ...core,
      id: "epub:managed-lake@u8:0",
      requested_source_id: "epub:managed-lake@u8:0",
      title: "Earlier Lake chapter",
    };
    await rememberActiveReading(
      second as SentenceStudyReadyContent["core"],
      scope,
    );
    const recent = createReadingBookmarkController({
      ...owner(),
      identity: readingBookmarkIdentity(
        second as SentenceStudyReadyContent["core"],
      ),
    });
    await recent.open();
    await recent.save({
      source_type: "epub",
      source_id: second.id,
      anchor: { kind: "sentence", index: 3 },
    });
    recent.dispose();
    await stop();
    await start();
    unregister.push(
      registerNavigationPreparation(runtime, request, bookmarks.storage),
    );
    const projection = await navigationContinueLocalResource(runtime, request, {
      locale: "en-US",
    }).read(await runtime.context());
    expect(projection.data?.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source_id: id,
          title: "Lake",
          progress_percent: (100 * 2) / 24,
        }),
        expect.objectContaining({
          source_id: second.id,
          title: "Earlier Lake chapter",
          progress_percent: (100 * 4) / 24,
        }),
      ]),
    );
  });
});

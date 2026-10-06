import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  apiGet,
  apiPost,
  ApiError,
  authService,
  getLocalLearningAccess,
  getLocalPodcastClipAccess,
  readingReviewApi,
  type LearningSnapshot,
  type PodcastClipPreparation,
  type ReadingReviewItem,
} from "@lumoralingo/api";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createCacheScope } from "../clientCache/identity";
import { chapterContentKey } from "../clientCache/localRetention";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { readingCoreResource } from "../clientCache/resources/readingCore";
import {
  readingReviewPreviewResource,
  podcastReviewPreviewResource,
} from "../clientCache/resources/reviewPreview";
import { projectedRecord } from "../localData/records";
import { LocalDataRuntime } from "../localData/runtime";
import { createLocalSqliteFixture } from "../localData/testing/sqliteFixture";
import {
  learningSubjectResource,
  registerLearning,
} from "../localData/features/learning";
import {
  createPodcastClipAudioOwner,
  type PodcastClipAudioStorage,
} from "../localData/features/podcastClipAudio";
import { registerPodcastClips } from "../localData/features/podcastClips";
import { prepareReadingMaterial } from "../localData/features/readingMaterial";
import { resolveReviewPreviewLaunch } from "./resolveReviewPreviewLaunch";

// Transport fixtures only: bindings, normalized projections, SQL transactions,
// evidence journal, material retention and session selection are real owners.
vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
}));
const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((fn) => fn());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiPost).mockReset();
});
const scope = createCacheScope("https://prepared-hub.test", "a");
const scopeB = createCacheScope("https://prepared-hub.test", "b");
const revision = "a".repeat(64);
const basis = `sha256:${"b".repeat(64)}`;
const readingItem = (id = 142): ReadingReviewItem => ({
  id,
  unit_source_id: `epub:book002:${id - 142}`,
  source_type: "epub",
  title: "Book002",
  due_at: "2026-10-04T00:00:00Z",
  enrolled_at: "2026-10-03T00:00:00Z",
  metadata: {},
});
const readingQueue = (items = [readingItem()]) => ({
  items,
  due_count: items.length,
  total_count: items.length,
});
const snapshot = (
  item: ReadingReviewItem,
  eligible = true,
): LearningSnapshot => ({
  protocol_version: 1,
  domain: "reading",
  target: String(item.id),
  content_revision: revision,
  basis,
  data: {
    eligible,
    item,
    sentence_total: 1,
    signals: [],
    review_targets: [
      {
        query_type: "word",
        normalized_query: "sentence",
        sentence_index: 0,
        sentence_text: "One sentence.",
      },
    ],
    highlight_sentence_indexes: [0],
    session_id: null,
  },
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function fixture() {
  vi.stubGlobal("BroadcastChannel", undefined);
  const sql = await createLocalSqliteFixture();
  cleanup.push(sql.close);
  const cache = new ClientReadCache(createMemoryCacheStorage());
  cleanup.push(() => cache.dispose());
  cache.setScope(scope);
  const runtime = new LocalDataRuntime(async () => sql.storage);
  vi.spyOn(runtime, "wake").mockImplementation(() => undefined);
  runtime.setAvailable(false);
  runtime.attach(cache);
  cleanup.push(() => runtime.dispose());
  const context = await runtime.context();
  vi.spyOn(authService, "captureLocalAdmissionGuard").mockReturnValue(
    () => true,
  );
  vi.mocked(apiGet).mockRejectedValue(new Error("offline"));
  vi.mocked(apiPost).mockRejectedValue(new Error("offline"));
  const request = vi.fn(async () => {
    throw new Error("offline");
  });
  const launch = (mode: "reading" | "podcast", signal?: AbortSignal) =>
    resolveReviewPreviewLaunch({
      cache,
      request,
      mode,
      locale: "en-US",
      signal,
    });
  async function holdRead() {
    const entered = deferred<void>(),
      release = deferred<void>();
    const query = sql.storage.query.bind(sql.storage);
    vi.spyOn(sql.storage, "query").mockImplementationOnce(async (...args) => {
      const result = await query(...args);
      entered.resolve();
      await release.promise;
      return result;
    });
    return { entered: entered.promise, release: () => release.resolve() };
  }
  return { ...sql, cache, runtime, context, request, launch, holdRead };
}
async function readingFixture(items = [readingItem()], prepare = true) {
  const value = await fixture();
  cleanup.push(registerLearning(value.runtime));
  await value.context.commit({
    origin: "remote",
    upserts: [
      projectedRecord(
        "resource-snapshots",
        "learning:queue:reading:due",
        readingQueue(items),
      ),
    ],
  });
  async function prepareEvidence(item: ReadingReviewItem, eligible = true) {
    vi.mocked(apiGet).mockResolvedValueOnce(snapshot(item, eligible));
    await learningSubjectResource("reading", String(item.id)).synchronize(
      value.context,
    );
  }
  if (prepare) for (const item of items) await prepareEvidence(item);
  vi.mocked(apiGet).mockClear();
  return { ...value, access: getLocalLearningAccess()!, prepareEvidence };
}
async function prepareText(
  value: Awaited<ReturnType<typeof fixture>>,
  item = readingItem(),
) {
  const request = vi.fn(async () =>
    Response.json(
      {
        requested_source_id: item.unit_source_id,
        id: item.unit_source_id,
        source_type: "epub",
        core_revision: revision,
        title: item.title,
        full_text: "One sentence.",
        sentence_count: 1,
        sentences: [{ index: 0, text: "One sentence." }],
        blocks: [{ type: "paragraph", text: "One sentence." }],
        metadata: { artifact_key: revision },
      },
      {
        headers: {
          "X-Lumora-Local-Retention": "v1",
          "X-Lumora-Content-Key": chapterContentKey(item.unit_source_id, true),
          "X-Lumora-Content-Revision": revision,
          ETag: `"${revision}"`,
          "Cache-Control": "private, max-age=0",
        },
      },
    ),
  );
  expect(
    await prepareReadingMaterial(
      value.context,
      { cache: value.cache, request },
      item.unit_source_id,
      revision,
      true,
    ),
  ).toMatchObject({ ready: true });
}
async function saveReadingPreview(
  cache: ClientReadCache,
  items = [readingItem()],
) {
  await cache.read(
    readingReviewPreviewResource(
      async () => Response.json(readingQueue(items)),
      "en-US",
    ),
  );
}
const bytes = new Uint8Array(32).fill(7);
const hash = createHash("sha256").update(bytes).digest("hex");
function preparation(
  queue: "due" | "new",
  ids: number[],
  sessionId: number | null = null,
): PodcastClipPreparation {
  return {
    protocol_version: 1,
    queue_kind: queue,
    prepared_at: "2026-10-04T00:00:00Z",
    session_id: sessionId,
    inventory: {
      due_count: queue === "due" ? ids.length : 0,
      new_count: queue === "new" ? ids.length : 0,
      pending_sync_count: 0,
      upload_failed_count: 0,
    },
    items: ids.map((id) => ({
      clip_id: id,
      basis,
      content_revision: `sha256:${revision}`,
      clip: {
        id,
        episode_id: 3,
        candidate_key: `clip:${id}`,
        title: `Clip ${id}`,
        start_seconds: 0,
        end_seconds: 10,
        duration_seconds: 10,
        transcript: "A short clip.",
        reasons: ["manual_clip"],
        is_manual: true,
        status: queue === "due" ? "scheduled" : "ready_new",
        asset_id: id,
        asset_sha256: hash,
        asset_url: `/api/podcast-review/assets/${id}`,
      },
    })),
  };
}
async function podcastFixture(
  dueIds: number[] = [],
  newIds: number[] = [4],
  sessionId: number | null = null,
) {
  const value = await fixture();
  const files = new Map<string, Uint8Array>();
  const audioStorage: PodcastClipAudioStorage = {
    sha256: async (bytes) => createHash("sha256").update(bytes).digest("hex"),
    files: {
      async read(key) {
        return files.get(key)?.slice() ?? null;
      },
      async write(key, bytes) {
        files.set(key, bytes.slice());
      },
      async remove(key) {
        files.delete(key);
      },
      async list(prefix) {
        return [...files.keys()].filter((key) => key.startsWith(prefix));
      },
      async open(key) {
        return files.has(key) ? { uri: `memory:${key}`, release() {} } : null;
      },
    },
  };
  const audioRequest = vi.fn(
    async (path: string) =>
      new Response(bytes.slice(), {
        headers: {
          "Content-Type": "audio/mp4",
          "Content-Length": String(bytes.length),
          "Cache-Control": "private, max-age=0",
          "X-Lumora-Local-Retention": "v1",
          "X-Lumora-Content-Key": `podcast-review-audio/${path.split("/").at(-1)}/v1`,
          "X-Lumora-Content-Revision": hash,
          ETag: `"${hash}"`,
        },
      }),
  );
  cleanup.push(registerPodcastClips(value.runtime, audioStorage, audioRequest));
  const due = preparation("due", dueIds, sessionId),
    fresh = preparation("new", newIds);
  await value.context.commit({
    origin: "remote",
    upserts: [
      projectedRecord("resource-snapshots", "clip:prepared:due", due),
      projectedRecord("resource-snapshots", "clip:prepared:new", fresh),
    ],
  });
  const audio = createPodcastClipAudioOwner(audioStorage, audioRequest);
  for (const item of [...due.items, ...fresh.items])
    await audio.prepare(value.context, item.clip);
  audioRequest.mockClear();
  return {
    ...value,
    files,
    audioRequest,
    due,
    fresh,
    access: getLocalPodcastClipAccess()!,
  };
}

describe("prepared ReviewHub launch through SQLite-backed Learning owners", () => {
  it("launches prepared Reading offline, ignoring a different cached display preview", async () => {
    const value = await readingFixture();
    await prepareText(value);
    await saveReadingPreview(value.cache, [readingItem(999)]);
    const read = vi.spyOn(value.access, "read");
    expect(await value.launch("reading")).toEqual({
      kind: "reading",
      itemId: 142,
      unitSourceId: readingItem().unit_source_id,
    });
    expect(read).toHaveBeenCalledWith(
      { type: "reading.queue", limit: 20 },
      expect.any(AbortSignal),
    );
    const core = await value.cache.read(
      readingCoreResource(value.request, {
        sourceId: readingItem().unit_source_id,
        locale: "en-US",
        includeSentences: true,
      }),
      { cacheOnly: true },
    );
    expect(core.retained).toBe(true);
    const session = await readingReviewApi.startSession(142);
    expect(session.item.id).toBe(142);
    expect(session.session_id).toMatch(/^local:/);
    expect(session).not.toHaveProperty("rating");
    expect(session).not.toHaveProperty("next_due_at");
    expect(value.request).not.toHaveBeenCalled();
    expect(apiGet).not.toHaveBeenCalled();
    expect(apiPost).not.toHaveBeenCalled();
  });
  it("rejects a display-only preview without any prepared business material", async () => {
    const value = await fixture();
    cleanup.push(registerLearning(value.runtime));
    await saveReadingPreview(value.cache);
    await expect(value.launch("reading")).rejects.toMatchObject({
      code: "missing",
    });
    expect(value.request).not.toHaveBeenCalled();
    expect(apiGet).not.toHaveBeenCalled();
  });
  it("rejects missing evidence even when chapter text and display preview are retained", async () => {
    const value = await readingFixture(undefined, false);
    await prepareText(value);
    await saveReadingPreview(value.cache);
    await expect(value.launch("reading")).rejects.toMatchObject({
      code: "missing",
    });
    expect(value.request).not.toHaveBeenCalled();
    expect(apiGet).not.toHaveBeenCalled();
  });
  it.each([403, 404, 410])(
    "rejects retained Reading evidence after preparation denial %s",
    async (status) => {
      const value = await readingFixture();
      vi.mocked(apiGet).mockRejectedValueOnce(
        new ApiError(status, "unavailable"),
      );
      await expect(
        learningSubjectResource("reading", "142").synchronize(value.context),
      ).rejects.toBeInstanceOf(ApiError);
      await expect(value.launch("reading")).rejects.toMatchObject({
        code: "conflict",
      });
      expect(
        (
          await value.storage.query(scope, {
            collection: "review-items",
            parent: "reading",
            limit: 20,
          })
        ).records,
      ).toHaveLength(1);
      expect(value.request).not.toHaveBeenCalled();
    },
  );
  it("excludes an ineligible frozen Reading item", async () => {
    const value = await readingFixture(undefined, false);
    await value.prepareEvidence(readingItem(), false);
    expect(await value.launch("reading")).toEqual({ kind: "empty" });
    expect(value.request).not.toHaveBeenCalled();
  });
  it("excludes a pending completed Reading answer and launches the next prepared item", async () => {
    const value = await readingFixture([readingItem(), readingItem(143)]);
    await saveReadingPreview(value.cache);
    const session = await readingReviewApi.startSession(142);
    await readingReviewApi.completeSession(session.session_id);
    expect(await value.launch("reading")).toEqual({
      kind: "reading",
      itemId: 143,
      unitSourceId: readingItem(143).unit_source_id,
    });
    const operations = await value.storage.operations(scope, 20);
    expect(operations).toHaveLength(2);
    expect(operations[1].payload).toMatchObject({
      command: { type: "reading.complete" },
    });
    expect(operations[1].payload).not.toHaveProperty("rating");
    expect(operations[1].payload).not.toHaveProperty("next_due_at");
    expect(value.request).not.toHaveBeenCalled();
    expect(apiGet).not.toHaveBeenCalled();
    expect(apiPost).not.toHaveBeenCalled();
  });
  it("rejects conflicted Reading evidence without discarding its pending operation", async () => {
    const value = await readingFixture();
    await readingReviewApi.startSession(142);
    const [operation] = await value.storage.operations(scope, 20);
    const quarantine = vi.spyOn(value.storage, "quarantine");
    vi.mocked(apiPost).mockRejectedValue(new ApiError(409, "conflict"));
    value.runtime.setAvailable(true);
    await value.runtime.flush();
    value.runtime.setAvailable(false);
    await expect(value.launch("reading")).rejects.toMatchObject({
      code: "conflict",
    });
    expect(quarantine).toHaveBeenCalledWith(scope, operation.id, "conflict");
    // The replay selector omits quarantined operations, not their evidence.
    expect(await value.storage.operations(scope, 20)).toEqual([]);
    const saved = await learningSubjectResource("reading", "142").read(
      value.context,
    );
    expect(saved.data).toMatchObject({
      failure: "conflict",
      head: operation.id,
      snapshot: { basis },
    });
    expect(value.request).not.toHaveBeenCalled();
  });
});

describe("prepared ReviewHub launch through SQLite-backed Podcast owners", () => {
  it.each([
    { due: [4, 5], fresh: [6], queue: "due" as const },
    { due: [], fresh: [4, 5], queue: "new" as const },
  ])(
    "selects actual saved $queue inventory and leaves ordered audio/session validation to start",
    async ({ due, fresh, queue }) => {
      const value = await podcastFixture(due, fresh);
      await value.cache.read(
        podcastReviewPreviewResource(
          async () =>
            Response.json({
              due_count: 0,
              new_count: 0,
              first_due_clip: null,
              first_new_clip: null,
            }),
          "en-US",
        ),
      );
      const inventory = vi.spyOn(value.access, "inventory");
      expect(await value.launch("podcast")).toEqual({ kind: "podcast", queue });
      expect(inventory).toHaveBeenCalledWith();
      expect(await value.storage.operations(scope, 20)).toEqual([]);
      const session = await value.access.start(queue, 20);
      expect(session.items.map((item) => item.clip.id)).toEqual(
        queue === "due" ? due : fresh,
      );
      expect(
        (await value.storage.operations(scope, 20))[0].payload,
      ).toMatchObject({
        command: {
          type: "clip.start",
          queue_kind: queue,
          selection: (queue === "due" ? due : fresh).map((clip_id) => ({
            clip_id,
            basis,
            content_revision: `sha256:${revision}`,
          })),
        },
      });
      expect(session).not.toHaveProperty("rating");
      expect(session).not.toHaveProperty("next_due_at");
      expect(value.request).not.toHaveBeenCalled();
      expect(value.audioRequest).not.toHaveBeenCalled();
      expect(apiGet).not.toHaveBeenCalled();
      expect(apiPost).not.toHaveBeenCalled();
    },
  );
  it("restores pending session inventory after saved windows disappear, then excludes locally answered Clips", async () => {
    const value = await podcastFixture([4, 5], []);
    const session = await value.access.start("due", 20);
    await value.context.commit({
      origin: "remote",
      removals: [
        { collection: "resource-snapshots", id: "clip:prepared:due" },
        { collection: "resource-snapshots", id: "clip:prepared:new" },
      ],
    });
    expect(await value.launch("podcast")).toEqual({
      kind: "podcast",
      queue: "due",
    });
    expect((await value.access.start("due", 20)).id).toBe(session.id);
    await value.access.answer(session.id, 4, {
      outcome: "understood",
      assistance: {},
    });
    expect(await value.launch("podcast")).toEqual({
      kind: "podcast",
      queue: "due",
    });
    expect((await value.access.inventory()).first_due_clip?.id).toBe(5);
    await value.access.answer(session.id, 5, {
      outcome: "understood",
      assistance: {},
    });
    expect(await value.launch("podcast")).toEqual({ kind: "empty" });
    expect(await value.storage.operations(scope, 20)).toHaveLength(3);
    expect(value.request).not.toHaveBeenCalled();
    expect(apiGet).not.toHaveBeenCalled();
    expect(apiPost).not.toHaveBeenCalled();
  });
  it("preserves an original server session's ordered prepared selection", async () => {
    const value = await podcastFixture([5, 4], [], 88);
    expect(await value.launch("podcast")).toEqual({
      kind: "podcast",
      queue: "due",
    });
    const session = await value.access.start("due", 1);
    expect(session.items.map((item) => item.clip.id)).toEqual([5, 4]);
    expect(
      (await value.storage.operations(scope, 20))[0].payload,
    ).toMatchObject({
      command: {
        expected_session_id: 88,
        selection: [{ clip_id: 5 }, { clip_id: 4 }],
      },
    });
  });
  it("does not turn saved counts into a session when retained audio is missing", async () => {
    const value = await podcastFixture([5, 4], [], 88);
    value.files.clear();
    expect(await value.launch("podcast")).toEqual({
      kind: "podcast",
      queue: "due",
    });
    await expect(value.access.start("due", 20)).rejects.toMatchObject({
      code: "missing",
    });
    expect(await value.storage.operations(scope, 20)).toEqual([]);
    expect(value.audioRequest).not.toHaveBeenCalled();
    expect(value.request).not.toHaveBeenCalled();
  });
  it("rejects missing Podcast preparation rather than using a display preview", async () => {
    const value = await podcastFixture();
    await value.context.commit({
      origin: "remote",
      removals: [
        { collection: "resource-snapshots", id: "clip:prepared:due" },
        { collection: "resource-snapshots", id: "clip:prepared:new" },
      ],
    });
    await expect(value.launch("podcast")).rejects.toMatchObject({
      code: "missing",
    });
    expect(value.request).not.toHaveBeenCalled();
  });
  it("denies withdrawn queue admission while retaining session evidence", async () => {
    const value = await podcastFixture();
    await value.access.start("new", 20);
    await value.context.commit({
      origin: "remote",
      upserts: [
        projectedRecord("resource-snapshots", "clip:admission:new", {
          restricted: true,
        }),
      ],
    });
    await expect(value.launch("podcast")).rejects.toMatchObject({
      code: "restricted",
    });
    expect(await value.storage.operations(scope, 20)).toHaveLength(1);
    expect(value.request).not.toHaveBeenCalled();
  });
});

describe("ReviewHub launch admission and cancellation", () => {
  for (const mode of ["reading", "podcast"] as const) {
    it.each(["aba", "abort", "denial"] as const)(
      `fences ${mode} after an awaited actual-owner read: %s`,
      async (fence) => {
        const value =
          mode === "reading" ? await readingFixture() : await podcastFixture();
        const held = await value.holdRead();
        const controller = new AbortController();
        const admission = value.cache.getAdmission();
        const pending = value.launch(mode, controller.signal);
        const rejected = expect(pending).rejects.toMatchObject({
          code: "obsolete",
        });
        await held.entered;
        if (fence === "aba") {
          value.cache.setScope(scopeB);
          value.cache.setScope(scope);
          expect(value.cache.getScope()).toBe(scope);
          expect(value.cache.getAdmission()).not.toBe(admission);
          expect(value.cache.getAdmission().epoch).toBeGreaterThan(
            admission.epoch,
          );
        } else if (fence === "abort") {
          controller.abort();
        } else {
          await value.cache.invalidateScope(
            scope,
            ["review-preview"],
            "forbidden",
          );
        }
        held.release();
        await rejected;
        expect(value.request).not.toHaveBeenCalled();
        expect(await value.storage.operations(scope, 20)).toEqual([]);
      },
    );
  }
  it("rejects an already aborted local launch without reading inventory", async () => {
    const value = await podcastFixture();
    const inventory = vi.spyOn(value.access, "inventory");
    const controller = new AbortController();
    controller.abort();
    await expect(
      value.launch("podcast", controller.signal),
    ).rejects.toMatchObject({ code: "obsolete" });
    expect(inventory).not.toHaveBeenCalled();
  });
  it.each(["reading", "podcast"] as const)(
    "fences an unbound late %s response across A-B-A",
    async (mode) => {
      const value = await fixture();
      const response = deferred<Response>();
      const request = vi.fn(() => response.promise);
      const pending = resolveReviewPreviewLaunch({
        cache: value.cache,
        request,
        mode,
        locale: "en-US",
      });
      const rejected = expect(pending).rejects.toMatchObject({
        code: "obsolete",
      });
      value.cache.setScope(scopeB);
      value.cache.setScope(scope);
      response.resolve(
        mode === "reading"
          ? Response.json(readingQueue())
          : Response.json({
              due_count: 1,
              new_count: 0,
              first_due_clip: null,
              first_new_clip: null,
            }),
      );
      await rejected;
    },
  );
  it("does not let a retired late HTTP denial invalidate readmitted A", async () => {
    const value = await fixture();
    const response = deferred<Response>();
    const invalidate = vi.spyOn(value.cache, "invalidateScope");
    const pending = resolveReviewPreviewLaunch({
      cache: value.cache,
      request: () => response.promise,
      mode: "reading",
      locale: "en-US",
    });
    const rejected = expect(pending).rejects.toMatchObject({
      code: "obsolete",
    });
    value.cache.setScope(scopeB);
    value.cache.setScope(scope);
    response.resolve(new Response(null, { status: 403 }));
    await rejected;
    expect(invalidate).not.toHaveBeenCalled();
  });
});

describe("unbound ReviewHub launch uses a real online preview fetch only", () => {
  it("fetches the current Reading queue instead of selecting a cached display preview", async () => {
    const value = await fixture();
    await saveReadingPreview(value.cache, [readingItem(999)]);
    const request = vi.fn(async () => Response.json(readingQueue()));
    expect(
      await resolveReviewPreviewLaunch({
        cache: value.cache,
        request,
        mode: "reading",
        locale: "en-US",
      }),
    ).toEqual({
      kind: "reading",
      itemId: 142,
      unitSourceId: readingItem().unit_source_id,
    });
    expect(request).toHaveBeenCalledWith(
      "/api/reading-review/queue?limit=20",
      expect.objectContaining({
        signal: expect.any(AbortSignal),
        headers: {},
      }),
    );
  });
  it.each([
    { due_count: 1, new_count: 2, expected: { kind: "podcast", queue: "due" } },
    { due_count: 0, new_count: 2, expected: { kind: "podcast", queue: "new" } },
    { due_count: 0, new_count: 0, expected: { kind: "empty" } },
  ])(
    "selects the current unbound Podcast inventory $expected.queue",
    async ({ expected, ...counts }) => {
      const value = await fixture();
      const request = vi.fn(async () =>
        Response.json({
          ...counts,
          first_due_clip: null,
          first_new_clip: null,
        }),
      );
      expect(
        await resolveReviewPreviewLaunch({
          cache: value.cache,
          request,
          mode: "podcast",
          locale: "en-US",
        }),
      ).toEqual(expected);
      expect(request).toHaveBeenCalledWith(
        "/api/podcast-review/inventory",
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    },
  );
  it("never falls back to a cached preview on offline failure", async () => {
    const value = await fixture();
    await saveReadingPreview(value.cache);
    await expect(value.launch("reading")).rejects.toMatchObject({
      code: "unavailable",
    });
    expect(value.request).toHaveBeenCalledTimes(1);
  });
  it.each([401, 403, 404])(
    "keeps authoritative HTTP denial %s and invalidates display previews",
    async (status) => {
      const value = await fixture();
      await saveReadingPreview(value.cache);
      const invalidate = vi.spyOn(value.cache, "invalidateScope");
      await expect(
        resolveReviewPreviewLaunch({
          cache: value.cache,
          request: async () => new Response(null, { status }),
          mode: "reading",
          locale: "en-US",
        }),
      ).rejects.toMatchObject({
        code:
          status === 401
            ? "unauthorized"
            : status === 403
              ? "forbidden"
              : "not-found",
      });
      expect(invalidate).toHaveBeenCalledWith(
        scope,
        ["review-preview"],
        expect.any(String),
      );
      expect(await value.cache.usage(scope, ["review-preview"])).toMatchObject({
        entries: 0,
      });
    },
  );
  it("rejects an unexpected not-modified response and an empty current queue", async () => {
    const value = await fixture();
    await expect(
      resolveReviewPreviewLaunch({
        cache: value.cache,
        request: async () => new Response(null, { status: 304 }),
        mode: "reading",
        locale: "en-US",
      }),
    ).rejects.toMatchObject({ code: "invalid-response" });
    expect(
      await resolveReviewPreviewLaunch({
        cache: value.cache,
        request: async () => Response.json(readingQueue([])),
        mode: "reading",
        locale: "en-US",
      }),
    ).toEqual({ kind: "empty" });
  });
});

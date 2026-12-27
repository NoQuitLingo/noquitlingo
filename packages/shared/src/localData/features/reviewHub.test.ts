// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  act,
  cleanup as cleanupReact,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import {
  apiGet,
  apiPost,
  ApiError,
  authService,
  getLocalPodcastClipAccess,
  type PodcastClipPreparation,
} from "@noquitlingo/api";
import { ClientReadCache } from "../../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../../clientCache/memoryStorage";
import { createCacheScope } from "../../clientCache/identity";
import type { NavigationRequest } from "../../clientCache/resources/navigation";
import { createClientReadQueryClient } from "../../hooks/clientReadQueryLifecycle";
import {
  useReviewHubReadModel,
  useReviewHubWarmup,
} from "../../hooks/useReviewHubReadModel";
import { resolveReviewPreviewLaunch } from "../../utils/resolveReviewPreviewLaunch";
import { createIndexedDbLocalDataStorage } from "../indexedDbStorage";
import { createLocalSqliteFixture } from "../testing/sqliteFixture";
import { bindLocalDataRuntime } from "../runtime";
import {
  LocalDataError,
  type LocalResource,
  type PreparationRecipe,
} from "../contracts";
import { projectedRecord } from "../records";
import { localInputDigest } from "../identity";
import { learningQueueResource, registerLearning } from "./learning";
import {
  createPodcastClipAudioOwner,
  type PodcastClipAudioStorage,
} from "./podcastClipAudio";
import { registerPodcastClips } from "./podcastClips";
import {
  sentenceReviewHubResource,
  readingReviewHubResource,
  podcastReviewHubResource,
} from "./reviewHub";

vi.mock("@noquitlingo/api", async (original) => ({
  ...(await original<typeof import("@noquitlingo/api")>()),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
}));
const disposers: Array<() => void> = [];
afterEach(() => {
  cleanupReact();
  disposers
    .splice(0)
    .reverse()
    .forEach((fn) => fn());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiPost).mockReset();
});
const scopeA = createCacheScope("https://hub.test", "a"),
  scopeB = createCacheScope("https://hub.test", "b");
const basis = `sha256:${"a".repeat(64)}`,
  revision = "material-1";
const sentence = (id = 1) => ({
  id,
  sentence_text: `Sentence ${id}`,
  source_id: "epub:book:0",
  due_at: "private-schedule",
});
const article = (id = 142200) => ({
  id,
  unit_source_id: "epub:book:0",
  title: `Article ${id}`,
  metadata: { source_title: "Book", provider_error: "private-provider" },
});
function prepared(
  domain: "sentence" | "reading",
  id: number,
  evidence: {
    action?: "easy";
    completed?: boolean;
    failure?: "restricted";
  } = {},
) {
  const retained = {
    protocol_version: 1,
    learning_language: "en",
    domain,
    target: String(id),
    basis,
    content_revision: revision,
    data: {
      eligible: true,
      item: domain === "sentence" ? sentence(id) : article(id),
      sentence_total: 4,
      signals: [],
      session_id: null,
      review_targets: ["private-target"],
      highlight_sentence_indexes: [1],
    },
  };
  return projectedRecord(
    "review-items",
    `${domain}:${localInputDigest(String(id))}`,
    {
      snapshot: retained,
      requiresPreparation: true,
      data: retained.data,
      head: null,
      preparedAt: 1,
      ...evidence,
    },
    { parent: domain, revision },
  );
}
const bytes = new Uint8Array(32).fill(7),
  hash = createHash("sha256").update(bytes).digest("hex");
const clip = {
  id: 4,
  episode_id: 3,
  learning_language: "en" as const,
  candidate_key: "clip",
  title: "Clip",
  start_seconds: 0,
  end_seconds: 10,
  duration_seconds: 10,
  transcript: "Private frozen transcript.",
  reasons: ["manual_clip"],
  is_manual: true,
  status: "ready_new" as const,
  asset_id: 2,
  asset_sha256: hash,
  asset_url: "/api/podcast-review/assets/2",
};
const clipPreparation: PodcastClipPreparation = {
  protocol_version: 1,
  queue_kind: "new",
  prepared_at: "2026-10-04T00:00:00Z",
  session_id: null,
  inventory: {
    new_count: 1,
    due_count: 0,
    pending_sync_count: 3,
    upload_failed_count: 0,
  },
  items: [
    {
      clip_id: clip.id,
      learning_language: "en",
      basis,
      content_revision: `sha256:${"b".repeat(64)}`,
      clip,
    },
  ],
};

for (const adapter of ["sqlite", "indexeddb"] as const)
  describe(`durable ReviewHub on ${adapter}`, () => {
    async function fixture() {
      vi.stubGlobal("BroadcastChannel", undefined);
      vi.stubGlobal("IDBKeyRange", IDBKeyRange);
      vi.spyOn(authService, "captureLocalAdmissionGuard").mockReturnValue(
        () => true,
      );
      const directory = mkdtempSync(join(tmpdir(), "noquitlingo-review-hub-")),
        filename = join(directory, "business.sqlite");
      disposers.push(() => rmSync(directory, { recursive: true, force: true }));
      const factory = new IDBFactory(),
        connections: IDBDatabase[] = [],
        open = factory.open.bind(factory);
      vi.spyOn(factory, "open").mockImplementation((name, version) => {
        const request = open(name, version);
        request.addEventListener("success", () =>
          connections.push(request.result),
        );
        return request;
      });
      let closeStorage = () => {};
      async function openStorage() {
        const sql =
          adapter === "sqlite"
            ? await createLocalSqliteFixture(filename)
            : undefined;
        const storage =
            sql?.storage ?? (await createIndexedDbLocalDataStorage(factory)),
          connection = connections.at(-1);
        let closed = false;
        closeStorage = () => {
          if (closed) return;
          closed = true;
          if (sql) sql.close();
          else connection!.close();
        };
        disposers.push(closeStorage);
        return storage;
      }
      let storage = await openStorage();
      const files = new Map<string, Uint8Array>();
      const audioStorage: PodcastClipAudioStorage = {
        sha256: async (bytes) =>
          createHash("sha256").update(bytes).digest("hex"),
        files: {
          async read(key) {
            return files.get(key)?.slice() ?? null;
          },
          async write(key, value) {
            files.set(key, value.slice());
          },
          async remove(key) {
            files.delete(key);
          },
          async list(prefix) {
            return [...files.keys()].filter((key) => key.startsWith(prefix));
          },
          async open(key) {
            return files.has(key)
              ? { uri: `memory:${key}`, release() {} }
              : null;
          },
        },
      };
      const audioRequest = vi.fn<NavigationRequest>(
        async () =>
          new Response(bytes.slice(), {
            headers: {
              "Content-Type": "audio/mp4",
              "Content-Length": String(bytes.length),
              "Cache-Control": "private, max-age=0",
              "X-NoQuitLingo-Local-Retention": "v1",
              "X-NoQuitLingo-Content-Key": "podcast-review-audio/2/v1",
              "X-NoQuitLingo-Content-Revision": hash,
              ETag: `"${hash}"`,
            },
          }),
      );
      const request = vi.fn<NavigationRequest>(async (path) =>
        Response.json(
          path.startsWith("/api/review/")
            ? { count: 1, items: [sentence()] }
            : path.startsWith("/api/reading-review/")
              ? { due_count: 1, total_count: 1, items: [article()] }
              : {
                  ...clipPreparation.inventory,
                  first_new_clip: clip,
                  first_due_clip: null,
                },
          { headers: { "Cache-Control": "private, no-store" } },
        ),
      );
      const resources = {
        sentence: sentenceReviewHubResource(request, "en-US"),
        reading: readingReviewHubResource(request, "en-US"),
        podcast: podcastReviewHubResource(request, "en-US"),
      };
      const recipes = new Map<string, PreparationRecipe>();
      let unbind = () => {},
        cache!: ClientReadCache,
        runtime!: ReturnType<typeof bindLocalDataRuntime>;
      async function bind() {
        cache = new ClientReadCache(createMemoryCacheStorage());
        cache.setScope(scopeA);
        runtime = bindLocalDataRuntime(cache, async () => storage);
        vi.spyOn(runtime, "wake").mockImplementation(() => undefined);
        runtime.setAvailable(false);
        await runtime.context();
        const register = runtime.registerRecipe.bind(runtime);
        vi.spyOn(runtime, "registerRecipe").mockImplementation((recipe) => {
          recipes.set(recipe.id, recipe);
          return register(recipe);
        });
        const learning = registerLearning(runtime),
          clips = registerPodcastClips(runtime, audioStorage, audioRequest);
        let closed = false;
        unbind = () => {
          if (closed) return;
          closed = true;
          clips();
          learning();
          runtime.dispose();
          cache.dispose();
        };
        // Capture each runtime, not mutable bindings, for fixture cleanup.
        disposers.push(unbind);
      }
      await bind();
      vi.mocked(apiGet).mockImplementation(async (path) => {
        if (path === "/api/podcast-review/local/prepare/new")
          return clipPreparation as never;
        if (path === "/api/podcast-review/local/prepare/due")
          return { ...clipPreparation, queue_kind: "due", items: [] } as never;
        throw new Error(`Unexpected preparation: ${path}`);
      });
      vi.mocked(apiPost).mockRejectedValue(new ApiError(503, "offline"));
      async function sync<T>(resource: LocalResource<T>, force = false) {
        runtime.setAvailable(true);
        try {
          await runtime.synchronize(resource, force);
        } finally {
          runtime.setAvailable(false);
        }
      }
      async function prepareQueues() {
        await (
          await runtime.context()
        ).commit({
          origin: "remote",
          upserts: [
            projectedRecord(
              "resource-snapshots",
              "learning:queue:sentence:due",
              { count: 1, items: [sentence()] },
            ),
            projectedRecord(
              "resource-snapshots",
              "learning:queue:reading:due",
              { due_count: 1, total_count: 1, items: [article()] },
            ),
            prepared("sentence", 1),
            prepared("reading", 142200),
          ],
        });
        runtime.setAvailable(true);
        try {
          await recipes.get("clip:prepared:new")!.run(await runtime.context());
          await recipes.get("clip:prepared:due")!.run(await runtime.context());
        } finally {
          runtime.setAvailable(false);
        }
        await createPodcastClipAudioOwner(audioStorage, audioRequest).prepare(
          await runtime.context(),
          clip,
        );
      }
      return {
        get runtime() {
          return runtime;
        },
        get cache() {
          return cache;
        },
        get storage() {
          return storage;
        },
        resources,
        request,
        audioRequest,
        recipes,
        sync,
        prepareQueues,
        async saveDisplays() {
          for (const resource of Object.values(resources))
            await sync(resource as LocalResource<unknown>);
        },
        async reopen() {
          unbind();
          closeStorage();
          storage = await openStorage();
          await bind();
        },
        forbidHttp() {
          request.mockClear().mockRejectedValue(new Error("offline"));
          audioRequest.mockClear().mockRejectedValue(new Error("offline"));
          vi.mocked(apiGet).mockClear().mockRejectedValue(new Error("offline"));
        },
      };
    }

    it("warms only saved projections, observes retained history and retires accounts before the first visit", async () => {
      const f = await fixture();
      await f.prepareQueues();
      await f.reopen();
      f.forbidHttp();
      const queries = createClientReadQueryClient(f.cache);
      disposers.push(queries.dispose);
      const options = {
        cache: f.cache,
        request: f.request,
        locale: "en-US",
        queryClient: queries.client,
      };
      const synchronize = vi.spyOn(f.runtime, "synchronize");
      renderHook(() => useReviewHubWarmup(options));
      const saved = () =>
        queries.client.getQueriesData<{ data?: unknown }>({
          queryKey: [
            "local-data",
            scopeA,
            f.runtime.getAdmission()!.epoch,
            "learning",
          ],
        });
      await waitFor(() => {
        expect(saved()).toHaveLength(3);
        expect(saved().every(([, result]) => result?.data !== undefined)).toBe(
          true,
        );
      });
      expect(synchronize).not.toHaveBeenCalled();
      expect(f.request).not.toHaveBeenCalled();
      expect(f.audioRequest).not.toHaveBeenCalled();
      expect(apiGet).not.toHaveBeenCalled();
      await act(async () => {
        await (
          await f.runtime.context()
        ).commit({
          origin: "local",
          upserts: [prepared("sentence", 1, { action: "easy" })],
        });
      });
      await waitFor(() =>
        expect(
          (
            saved().find(([key]) =>
              String(key[4]).includes("review-hub-sentence"),
            )?.[1]?.data as { dueCount?: number }
          )?.dueCount,
        ).toBe(0),
      );
      const view = renderHook(() => useReviewHubReadModel(options));
      expect(view.result.current.data).toMatchObject({
        loading: false,
        sentence: { dueCount: 0 },
        reading: { dueCount: 1 },
        podcast: { newCount: 1 },
      });
      await act(async () => f.cache.setScope(scopeB));
      expect(view.result.current.data.sentence).toBeUndefined();
      expect(view.result.current.data.reading).toBeUndefined();
      expect(view.result.current.data.podcast).toBeUndefined();
    });

    it("closes and reopens prepared normal Hub data offline before the Hub ever saved a preview", async () => {
      const f = await fixture();
      await f.prepareQueues();
      await f.reopen();
      f.forbidHttp();
      const queries = createClientReadQueryClient(f.cache);
      disposers.push(queries.dispose);
      const hook = renderHook(() =>
        useReviewHubReadModel({
          cache: f.cache,
          request: f.request,
          locale: "en-US",
          queryClient: queries.client,
        }),
      );
      await waitFor(() => {
        expect(hook.result.current.data.sentence?.dueCount).toBe(1);
        expect(hook.result.current.data.reading?.items[0]?.id).toBe(142200);
        expect(hook.result.current.data.podcast?.newCount).toBe(1);
      });
      expect(hook.result.current.data.loading).toBe(false);
      expect(hook.result.current.data.sync).toBeUndefined(); // Live fourth query was not persisted.
      await expect(
        hook.result.current.actions.resolveLaunch("reading"),
      ).resolves.toEqual({
        kind: "reading",
        itemId: 142200,
        unitSourceId: "epub:book:0",
      });
      expect(apiGet).not.toHaveBeenCalled();
      expect(f.audioRequest).not.toHaveBeenCalled();
      expect(f.request.mock.calls.map(([path]) => path)).toEqual([
        "/api/podcast-review/inventory",
      ]);
      await act(async () => {
        await (
          await f.runtime.context()
        ).commit({
          origin: "local",
          upserts: [
            prepared("sentence", 1, { action: "easy" }),
            prepared("reading", 142200, { completed: true }),
          ],
        });
        const clips = getLocalPodcastClipAccess()!,
          active = await clips.start("new", 20);
        await clips.answer(active.id, clip.id, {
          outcome: "understood",
          assistance: {},
        });
      });
      await waitFor(() => {
        expect(hook.result.current.data.sentence?.dueCount).toBe(0);
        expect(hook.result.current.data.reading?.dueCount).toBe(0);
        expect(hook.result.current.data.podcast?.newCount).toBe(0);
      });
      hook.unmount();
      await f.reopen();
      f.forbidHttp();
      expect(
        (await f.resources.reading.read(await f.runtime.context())).data,
      ).toMatchObject({ dueCount: 0, items: [] });
      expect(
        (await f.resources.podcast.read(await f.runtime.context())).data,
      ).toMatchObject({ newCount: 0, items: [] });
      expect((await f.storage.operations(scopeA, 100)).length).toBe(2);
    });

    it("persists only strict display allowlists, retains as-of missing windows, and never launches them unprepared", async () => {
      const f = await fixture();
      await f.saveDisplays();
      await f.reopen();
      f.forbidHttp();
      for (const resource of Object.values(f.resources)) {
        const result = await resource.read(await f.runtime.context());
        expect(result.data).toBeDefined();
        expect(result.complete).toBe(false);
        expect(JSON.stringify(result.data)).not.toMatch(
          /private|due_at|basis|transcript|asset_url|pending_sync|review_targets/,
        );
      }
      expect(
        (await f.resources.reading.read(await f.runtime.context())).data
          ?.dueCount,
      ).toBe(1);
      await expect(
        resolveReviewPreviewLaunch({
          cache: f.cache,
          request: f.request,
          locale: "en-US",
          mode: "reading",
        }),
      ).rejects.toMatchObject({ code: "missing" });
      expect(f.request).not.toHaveBeenCalled();
      expect(apiGet).not.toHaveBeenCalled();
    });

    it("caps normalized projections at four Sentences and twenty Articles without guessing unknown counts", async () => {
      const f = await fixture(),
        context = await f.runtime.context();
      const sentences = Array.from({ length: 5 }, (_, i) => sentence(i + 1)),
        articles = Array.from({ length: 21 }, (_, i) => article(142200 + i));
      await context.commit({
        origin: "remote",
        upserts: [
          projectedRecord(
            "resource-snapshots",
            learningQueueResource("sentence").id,
            { count: 5, items: sentences },
          ),
          projectedRecord(
            "resource-snapshots",
            learningQueueResource("reading").id,
            { due_count: 21, total_count: 21, items: articles },
          ),
        ],
      });
      await context.commit({
        origin: "remote",
        upserts: [
          ...sentences.map((item) => prepared("sentence", item.id)),
          ...articles.map((item) => prepared("reading", item.id)),
        ],
      });
      expect((await f.resources.sentence.read(context)).data).toMatchObject({
        dueCount: 5,
        items: sentences.slice(0, 4).map(({ id }) => ({ id })),
      });
      expect(
        (await f.resources.reading.read(context)).data?.items,
      ).toHaveLength(20);
      await context.commit({
        origin: "remote",
        upserts: [
          projectedRecord(
            "resource-snapshots",
            learningQueueResource("reading").id,
            { items: [] },
          ),
        ],
      });
      await expect(f.resources.reading.read(context)).rejects.toMatchObject({
        code: "invalid-response",
      });
    });

    it("excludes restricted prepared items rather than falling back to a saved launch item", async () => {
      const f = await fixture();
      await f.prepareQueues();
      await f.saveDisplays();
      await (
        await f.runtime.context()
      ).commit({
        origin: "remote",
        upserts: [prepared("reading", 142200, { failure: "restricted" })],
      });
      const result = await f.resources.reading.read(await f.runtime.context());
      expect(result.data?.items).toEqual([]);
      expect(result.complete).toBe(false);
      expect(result.data?.dueCount).toBe(1); // As-of scheduling count, not an invented clear queue.
    });

    it("withdraws only a confirmed snapshot denial across reopen until real explicit Retry succeeds", async () => {
      const f = await fixture();
      await f.prepareQueues();
      await f.saveDisplays();
      f.request.mockResolvedValue(new Response(null, { status: 403 }));
      await expect(f.sync(f.resources.reading, true)).rejects.toMatchObject({
        code: "forbidden",
      });
      await f.reopen();
      await expect(
        f.resources.reading.read(await f.runtime.context()),
      ).rejects.toMatchObject({ code: "restricted" });
      expect(
        (await f.resources.sentence.read(await f.runtime.context())).data
          ?.dueCount,
      ).toBe(1);
      f.request
        .mockClear()
        .mockResolvedValue(
          Response.json({ due_count: 1, total_count: 1, items: [article()] }),
        );
      await expect(f.sync(f.resources.reading)).rejects.toMatchObject({
        code: "restricted",
      });
      expect(f.request).not.toHaveBeenCalled();
      await f.sync(f.resources.reading, true);
      expect(
        (await f.resources.reading.read(await f.runtime.context())).data
          ?.items[0]?.id,
      ).toBe(142200);
    });

    it.each([403, 409])(
      "never falls back through a preserved Podcast session failure %i",
      async (status) => {
        const f = await fixture();
        await f.prepareQueues();
        await f.saveDisplays();
        const clips = getLocalPodcastClipAccess()!,
          session = await clips.start("new", 20);
        const operation = (await f.storage.operations(scopeA, 100))[0];
        const queries = createClientReadQueryClient(f.cache);
        disposers.push(queries.dispose);
        const hook = renderHook(() =>
          useReviewHubReadModel({
            cache: f.cache,
            request: f.request,
            locale: "en-US",
            queryClient: queries.client,
          }),
        );
        await waitFor(() =>
          expect(hook.result.current.data.podcast?.newCount).toBe(1),
        );
        vi.mocked(apiPost).mockRejectedValue(
          new ApiError(status, "replay_denied"),
        );
        await act(async () => {
          f.runtime.setAvailable(true);
          await f.runtime.flush();
          f.runtime.setAvailable(false);
        });
        await waitFor(() => {
          expect(hook.result.current.data.podcast).toBeUndefined();
          expect(hook.result.current.data.reading?.dueCount).toBe(1);
        });
        hook.unmount();
        queries.dispose();
        await f.reopen();
        await expect(
          f.resources.podcast.read(await f.runtime.context()),
        ).rejects.toMatchObject({
          code: status === 403 ? "restricted" : "conflict",
        });
        // Successful display acquisition must not clear a quarantined session/evidence.
        await f.sync(f.resources.podcast, true);
        await expect(
          f.resources.podcast.read(await f.runtime.context()),
        ).rejects.toBeInstanceOf(LocalDataError);
        // operations() exposes replayable work only; retained failure/evidence owns
        // the exact original start identity instead of silently rebasing it.
        const retained = await f.storage.query(scopeA, {
          collection: "review-sessions",
          ids: [String(session.id)],
          limit: 1,
        });
        expect(retained.records).toHaveLength(1);
        expect(retained.records[0].value).toMatchObject({
          head: operation.id,
          startOperation: operation.id,
          failure: status === 403 ? "restricted" : "conflict",
        });
      },
    );

    it("requires the existing Podcast preparation Retry to readmit a restricted local queue", async () => {
      const f = await fixture();
      await f.prepareQueues();
      await f.saveDisplays();
      vi.mocked(apiGet).mockRejectedValue(
        new ApiError(403, "preparation_denied"),
      );
      f.runtime.requestRefresh();
      f.runtime.setAvailable(true);
      await expect(
        f.recipes.get("clip:prepared:new")!.run(await f.runtime.context()),
      ).rejects.toBeInstanceOf(ApiError);
      f.runtime.setAvailable(false);
      await f.reopen();
      await expect(
        f.resources.podcast.read(await f.runtime.context()),
      ).rejects.toMatchObject({ code: "restricted" });
      await f.sync(f.resources.podcast, true);
      await expect(
        f.resources.podcast.read(await f.runtime.context()),
      ).rejects.toMatchObject({ code: "restricted" });
      vi.mocked(apiGet).mockResolvedValue(clipPreparation);
      f.runtime.setAvailable(true);
      await getLocalPodcastClipAccess()!.retry("new");
      f.runtime.setAvailable(false);
      expect(
        (await f.resources.podcast.read(await f.runtime.context())).data
          ?.newCount,
      ).toBe(1);
    });

    it("fences late display synchronization through account A-B-A without committing the retired result", async () => {
      const f = await fixture();
      await f.saveDisplays();
      let release!: () => void;
      f.request.mockImplementation(
        () =>
          new Promise((resolve) => {
            release = () =>
              resolve(
                Response.json({
                  due_count: 9,
                  total_count: 9,
                  items: [article(99)],
                }),
              );
          }),
      );
      const work = f.resources.reading.synchronize(await f.runtime.context());
      const rejected = expect(work).rejects.toBeInstanceOf(Error);
      await waitFor(() => expect(release).toBeTypeOf("function"));
      f.cache.setScope(scopeB);
      f.cache.setScope(scopeA);
      await f.runtime.context();
      release();
      await rejected;
      expect(
        (await f.resources.reading.read(await f.runtime.context())).data
          ?.items[0]?.id,
      ).toBe(142200);
    });

    it("withdraws an awaited local Podcast inventory on cancellation and account ABA", async () => {
      const f = await fixture();
      await f.prepareQueues();
      const access = getLocalPodcastClipAccess()!,
        inventory = access.inventory.bind(access);
      for (const transition of ["cancel", "aba"] as const) {
        let release!: () => void;
        vi.spyOn(access, "inventory").mockImplementation(async (options) => {
          const result = await inventory(options);
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          return result;
        });
        const context = await f.runtime.context(),
          controller = new AbortController();
        const work = f.resources.podcast.read(
          transition === "cancel"
            ? { ...context, signal: controller.signal }
            : context,
        );
        const rejected = expect(work).rejects.toMatchObject({
          code: "retired",
        });
        await waitFor(() => expect(release).toBeTypeOf("function"));
        if (transition === "cancel") controller.abort();
        else {
          f.cache.setScope(scopeB);
          f.cache.setScope(scopeA);
          await f.runtime.context();
        }
        release();
        await rejected;
        vi.mocked(access.inventory).mockRestore();
      }
    });
  });

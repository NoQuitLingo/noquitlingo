import { afterEach, describe, expect, it, vi } from "vitest";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { ClientReadCache } from "../../clientCache/clientReadCache";
import { CacheReadError } from "../../clientCache/errors";
import { createCacheKey, createCacheScope } from "../../clientCache/identity";
import { chapterContentKey } from "../../clientCache/localRetention";
import { createMemoryCacheStorage } from "../../clientCache/memoryStorage";
import { readingCoreResource } from "../../clientCache/resources/readingCore";
import { LocalDataError } from "../contracts";
import { createIndexedDbLocalDataStorage } from "../indexedDbStorage";
import { LocalDataRuntime } from "../runtime";
import { createLocalSqliteFixture } from "../testing/sqliteFixture";
import type {
  MediaReadCache,
  MediaResource,
} from "../../clientCache/media/mediaReadCache";
import { localImageOwner, type LocalImageOwner } from "./images";
import {
  prepareReadingMaterial,
  readingMaterialCheckpoint,
  type ReadingMaterialOwner,
} from "./readingMaterial";

const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((fn) => fn());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const scope = createCacheScope("https://reading-material.test", "a");
const sourceId = "epub:book:0",
  revision = "a".repeat(64);
const imagePath = (index: number) => `Images/${index}.jpg`;
const imageUri = (index: number) =>
  `/api/content/delivery/image/42/images/${String(index + 1).padStart(64, "0")}?revision=${revision}`;

describe("local-only image preparation", () => {
  it.each(["saved", "missing"] as const)(
    "never starts acquisition for %s bytes",
    async (state) => {
      const release = vi.fn();
      const resource: MediaResource = { key: "a".repeat(64), fetch: vi.fn() };
      const read = vi.fn<MediaReadCache["read"]>();
      if (state === "saved")
        read.mockResolvedValue({
          file: { uri: "file:///retained-image", bytes: 12, release },
          updatedAt: 1,
          source: "disk",
          refreshFailed: false,
        });
      else read.mockRejectedValue(new CacheReadError("unavailable"));
      const owner = localImageOwner({
        cache: () => ({ read }) as unknown as MediaReadCache,
        resource: async () => resource,
      });
      const signal = new AbortController().signal;
      const result = owner.prepare(imageUri(0), "pages", signal, undefined, {
        localOnly: true,
      });
      if (state === "saved") {
        await expect(result).resolves.toBe(true);
        expect(release).toHaveBeenCalledOnce();
      } else {
        await expect(result).rejects.toMatchObject({ code: "unavailable" });
        expect(release).not.toHaveBeenCalled();
      }
      expect(read).toHaveBeenCalledExactlyOnceWith(resource, {
        cacheOnly: true,
        signal,
      });
      expect(resource.fetch).not.toHaveBeenCalled();
    },
  );
});

for (const adapter of ["sqlite", "indexeddb"] as const)
  describe(`Reading material on ${adapter}`, () => {
    async function fixture(imageCount = 0) {
      vi.stubGlobal("BroadcastChannel", undefined);
      vi.stubGlobal("IDBKeyRange", IDBKeyRange);
      let now = 1_800_000_000_000;
      vi.spyOn(Date, "now").mockImplementation(() => now);
      const sql =
        adapter === "sqlite" ? await createLocalSqliteFixture() : undefined;
      if (sql) cleanup.push(sql.close);
      const storage =
        sql?.storage ??
        (await createIndexedDbLocalDataStorage(new IDBFactory()));
      const contentStorage = createMemoryCacheStorage();
      const response = {
        retained: true,
        noStore: false,
        revision,
        failSentences: false,
        missingUri: false,
        missingPath: false,
      };
      const request = vi.fn(async (path: string) => {
        const params = new URL(path, "https://reading-material.test")
          .searchParams;
        const sentences = params.get("include_sentences") === "true";
        if (sentences && response.failSentences) throw new Error("offline");
        const headers: Record<string, string> = {
          "Cache-Control": response.noStore ? "no-store" : "private, max-age=0",
        };
        if (response.retained && !response.noStore)
          Object.assign(headers, {
            "X-Lumora-Local-Retention": "v1",
            "X-Lumora-Content-Key": chapterContentKey(sourceId, sentences),
            "X-Lumora-Content-Revision": response.revision,
            ETag: `"${response.revision}"`,
          });
        return Response.json(
          {
            requested_source_id: sourceId,
            id: sourceId,
            source_type: "epub",
            core_revision: response.revision,
            title: "Chapter",
            full_text: "One.",
            sentence_count: 1,
            blocks: [
              { type: "paragraph", text: "One." },
              ...Array.from({ length: imageCount }, (_, index) => ({
                type: "image",
                ...(response.missingPath && index === 0
                  ? {}
                  : { image_path: imagePath(index) }),
              })),
            ],
            sentences: [{ index: 0, text: "One." }],
            metadata: {
              artifact_key: response.revision,
              image_delivery_urls: Object.fromEntries(
                Array.from({ length: imageCount }, (_, index) => [
                  imagePath(index),
                  imageUri(index),
                ]).filter((_, index) => !response.missingUri || index !== 0),
              ),
            },
          },
          { headers },
        );
      });
      // This is the image owner's readiness boundary, not real file verification.
      const availableImages = new Set<string>();
      const prepareImage = vi.fn<LocalImageOwner["prepare"]>(
        async (uri, _kind, _signal, _version, options) => {
          if (!options?.localOnly) availableImages.add(uri);
          return availableImages.has(uri);
        },
      );
      let runtime!: LocalDataRuntime, cache!: ClientReadCache;
      async function restart() {
        runtime?.dispose();
        cache?.dispose();
        runtime = new LocalDataRuntime(async () => storage);
        vi.spyOn(runtime, "wake").mockImplementation(() => undefined);
        runtime.setAvailable(false);
        runtime.setScope(scope);
        cache = new ClientReadCache(contentStorage);
        cache.setScope(scope);
        const currentRuntime = runtime,
          currentCache = cache;
        cleanup.push(
          () => currentRuntime.dispose(),
          () => currentCache.dispose(),
        );
        return runtime.context();
      }
      await restart();
      const owner = (): ReadingMaterialOwner => ({
        cache,
        request,
        images: { prepare: prepareImage },
      });
      return {
        storage,
        contentStorage,
        response,
        request,
        prepareImage,
        availableImages,
        restart,
        owner,
        context: () => runtime.context(),
        runtime: () => runtime,
        advance: (timestamp: number) => {
          now = timestamp;
        },
        now: () => now,
      };
    }

    it("waits for a delayed content commit before recording preparation readiness", async () => {
      const f = await fixture(),
        context = await f.context();
      const original = f.contentStorage.commit;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const commit = vi
        .spyOn(f.contentStorage, "commit")
        .mockImplementation(async (...args) => {
          await gate;
          return original(...args);
        });
      const preparation = prepareReadingMaterial(
        context,
        f.owner(),
        sourceId,
        revision,
        false,
      );
      try {
        await vi.waitFor(() => expect(commit).toHaveBeenCalledOnce());
        expect(
          await context.checkpoint(readingMaterialCheckpoint(sourceId, false)),
        ).toBeNull();
      } finally {
        release();
      }
      await expect(preparation).resolves.toEqual({
        attempted: true,
        ready: true,
      });
      expect(
        await context.checkpoint(readingMaterialCheckpoint(sourceId, false)),
      ).toMatchObject({
        coverage: "complete",
        cursor: { textReady: true, assetsReady: true, failures: 0 },
      });
    });

    it("does not automatically retry a deleted chapter after restart, but allows explicit retry", async () => {
      const f = await fixture();
      f.request.mockImplementation(
        async () => new Response(null, { status: 404 }),
      );
      await expect(
        prepareReadingMaterial(
          await f.context(),
          f.owner(),
          sourceId,
          revision,
          false,
        ),
      ).resolves.toEqual({ attempted: true, ready: false });
      const context = await f.restart();
      f.advance(f.now() + 600_000);
      await expect(
        prepareReadingMaterial(context, f.owner(), sourceId, revision, false),
      ).resolves.toEqual({ attempted: false, ready: false });
      expect(f.request).toHaveBeenCalledOnce();
      await expect(
        prepareReadingMaterial(
          { ...context, refreshRequested: true },
          f.owner(),
          sourceId,
          revision,
          false,
        ),
      ).resolves.toEqual({ attempted: true, ready: false });
      expect(f.request).toHaveBeenCalledTimes(2);
    });

    it("keeps independent representation checkpoints and success/failure cooldowns across owner restart", async () => {
      const f = await fixture();
      const context = await f.context();
      expect(readingMaterialCheckpoint(sourceId, false)).not.toBe(
        readingMaterialCheckpoint(sourceId, true),
      );
      await expect(
        prepareReadingMaterial(context, f.owner(), sourceId, revision, false),
      ).resolves.toEqual({ attempted: true, ready: true });
      f.response.failSentences = true;
      await expect(
        prepareReadingMaterial(context, f.owner(), sourceId, revision, true),
      ).resolves.toEqual({ attempted: true, ready: false });
      const success = await context.checkpoint(
        readingMaterialCheckpoint(sourceId, false),
      );
      const failure = await context.checkpoint(
        readingMaterialCheckpoint(sourceId, true),
      );
      expect(success).toMatchObject({
        snapshot: revision,
        coverage: "complete",
        cursor: {
          includeSentences: false,
          textReady: true,
          assetsReady: true,
          failures: 0,
        },
      });
      expect(failure).toMatchObject({
        snapshot: revision,
        coverage: "partial",
        cursor: {
          includeSentences: true,
          textReady: false,
          assetsReady: false,
          failures: 1,
        },
      });
      const failedCursor = failure!.cursor as { retryAt: number };
      const successfulCursor = success!.cursor as { retryAt: number };
      expect(failedCursor.retryAt).toBeGreaterThan(f.now());
      expect(successfulCursor.retryAt).toBeGreaterThan(failedCursor.retryAt);
      const resource = readingCoreResource(f.request, {
        sourceId,
        includeSentences: false,
        locale: "en-US",
      });
      const bytes = (
        await f.contentStorage.read(scope, createCacheKey(resource), f.now())
      ).entry;
      expect(bytes).not.toBeNull();

      const restarted = await f.restart();
      expect(await restarted.checkpoint(success!.id)).toEqual(success);
      expect(await restarted.checkpoint(failure!.id)).toEqual(failure);
      const requests = f.request.mock.calls.length;
      await expect(
        prepareReadingMaterial(restarted, f.owner(), sourceId, revision, false),
      ).resolves.toEqual({ attempted: false, ready: true });
      await expect(
        prepareReadingMaterial(restarted, f.owner(), sourceId, revision, true),
      ).resolves.toEqual({ attempted: false, ready: false });
      expect(f.request).toHaveBeenCalledTimes(requests);
      expect(
        (await f.contentStorage.read(scope, createCacheKey(resource), f.now()))
          .entry?.payload,
      ).toBe(bytes!.payload);
      f.advance(failedCursor.retryAt + 1);
      f.response.failSentences = false;
      await expect(
        prepareReadingMaterial(restarted, f.owner(), sourceId, revision, true),
      ).resolves.toEqual({ attempted: true, ready: true });
      expect(await restarted.checkpoint(success!.id)).toEqual(success);
      expect(await restarted.checkpoint(failure!.id)).toMatchObject({
        coverage: "complete",
        cursor: { textReady: true, failures: 0 },
      });
      expect(
        f.request.mock.calls.map(([path]) =>
          new URL(path, "https://reading-material.test").searchParams.get(
            "include_sentences",
          ),
        ),
      ).toEqual(["false", "true", "true"]);
    });

    it.each([
      "temporary",
      "revision-mismatch",
      "no-store",
      "content-write-failure",
    ] as const)("does not publish text readiness for %s", async (failure) => {
      const f = await fixture();
      if (failure === "temporary") f.response.retained = false;
      if (failure === "revision-mismatch") f.response.revision = "b".repeat(64);
      if (failure === "no-store") f.response.noStore = true;
      if (failure === "content-write-failure")
        vi.spyOn(f.contentStorage, "commit").mockRejectedValue(
          new Error("content-disk-full"),
        );
      const context = await f.context();
      await expect(
        prepareReadingMaterial(context, f.owner(), sourceId, revision, false),
      ).resolves.toEqual({ attempted: true, ready: false });
      expect(
        await context.checkpoint(readingMaterialCheckpoint(sourceId, false)),
      ).toMatchObject({
        coverage: "partial",
        cursor: { textReady: false, assetsReady: false, failures: 1 },
      });
      expect(
        (
          await context.query({
            collection: "open-targets",
            parent: "reading:prepared",
            limit: 20,
          })
        ).records,
      ).toEqual([]);
      const resource = readingCoreResource(f.request, {
        sourceId,
        includeSentences: false,
        locale: "en-US",
      });
      const requests = f.request.mock.calls.length;
      if (failure === "temporary") {
        await expect(
          f
            .owner()
            .cache.read(resource, { cacheOnly: true, signal: context.signal }),
        ).resolves.toMatchObject({ retained: false });
      } else if (failure === "revision-mismatch") {
        await expect(
          f
            .owner()
            .cache.read(resource, { cacheOnly: true, signal: context.signal }),
        ).resolves.toMatchObject({
          retained: true,
          data: { metadata: { artifact_key: "b".repeat(64) } },
        });
      } else {
        await expect(
          f
            .owner()
            .cache.read(resource, { cacheOnly: true, signal: context.signal }),
        ).rejects.toMatchObject({ code: "unavailable" });
      }
      expect(f.request).toHaveBeenCalledTimes(requests);
    });

    it("acquires five images in 2/2/1 turns, restores progress, and reopens all images locally before completing", async () => {
      const f = await fixture(5);
      let context = await f.context();
      await expect(
        prepareReadingMaterial(context, f.owner(), sourceId, revision, false),
      ).resolves.toEqual({ attempted: true, ready: false });
      expect(f.request).toHaveBeenCalledOnce();
      expect(f.prepareImage.mock.calls.map(([uri]) => uri)).toEqual([
        imageUri(0),
        imageUri(1),
      ]);
      expect(
        await context.checkpoint(readingMaterialCheckpoint(sourceId, false)),
      ).toMatchObject({
        coverage: "partial",
        cursor: { textReady: true, assetsReady: false, images: 2, failures: 0 },
      });
      expect(
        (
          await context.query({
            collection: "open-targets",
            parent: "reading:prepared",
            limit: 20,
          })
        ).records,
      ).toHaveLength(1);
      context = await f.restart();
      const perTurn: number[] = [2];
      for (const ready of [false, true]) {
        const before = f.prepareImage.mock.calls.length;
        await expect(
          prepareReadingMaterial(context, f.owner(), sourceId, revision, false),
        ).resolves.toEqual({ attempted: true, ready });
        perTurn.push(
          f.prepareImage.mock.calls
            .slice(before)
            .filter((call) => !call[4]?.localOnly).length,
        );
      }
      expect(perTurn).toEqual([2, 2, 1]);
      expect(
        f.prepareImage.mock.calls
          .filter((call) => !call[4]?.localOnly)
          .map(([uri]) => uri),
      ).toEqual(Array.from({ length: 5 }, (_, index) => imageUri(index)));
      expect(
        f.prepareImage.mock.calls
          .filter((call) => call[4]?.localOnly)
          .map(([uri]) => uri),
      ).toEqual(Array.from({ length: 5 }, (_, index) => imageUri(index)));
      expect(
        f.prepareImage.mock.calls.every((call) => call[1] === "pages"),
      ).toBe(true);
      expect(
        f.prepareImage.mock.calls
          .slice(2)
          .every((call) => call[2] === context.signal),
      ).toBe(true);
      expect(
        await context.checkpoint(readingMaterialCheckpoint(sourceId, false)),
      ).toMatchObject({
        coverage: "complete",
        cursor: { textReady: true, assetsReady: true, images: 5, failures: 0 },
      });
    });

    it.each([
      "missing-uri",
      "missing-path",
      "missing-bytes",
      "media-read-error",
    ] as const)(
      "keeps retained text partial when an essential image has %s",
      async (failure) => {
        const f = await fixture(1);
        if (failure === "missing-uri") f.response.missingUri = true;
        if (failure === "missing-path") f.response.missingPath = true;
        if (failure === "missing-bytes")
          f.prepareImage.mockResolvedValue(false);
        if (failure === "media-read-error")
          f.prepareImage.mockRejectedValue(new Error("media-read-failed"));
        const context = await f.context();
        await expect(
          prepareReadingMaterial(context, f.owner(), sourceId, revision, false),
        ).resolves.toEqual({ attempted: true, ready: false });
        const saved = await context.checkpoint(
          readingMaterialCheckpoint(sourceId, false),
        );
        expect(saved).toMatchObject({
          coverage: "partial",
          cursor: {
            textReady: true,
            assetsReady: false,
            images: 0,
            failures: 1,
          },
        });
        expect((saved!.cursor as { retryAt: number }).retryAt).toBeGreaterThan(
          f.now(),
        );
        expect(
          (
            await context.query({
              collection: "open-targets",
              parent: "reading:prepared",
              limit: 20,
            })
          ).records[0],
        ).toMatchObject({ revision });
        if (failure === "missing-uri" || failure === "missing-path")
          expect(f.prepareImage).not.toHaveBeenCalled();
        const before = f.prepareImage.mock.calls.length;
        await expect(
          prepareReadingMaterial(context, f.owner(), sourceId, revision, false),
        ).resolves.toEqual({ attempted: false, ready: false });
        expect(f.prepareImage).toHaveBeenCalledTimes(before);
      },
    );

    it.each(["false", "throw"] as const)(
      "repairs an earlier image after final local-only verification reports %s",
      async (missing) => {
        const f = await fixture(5),
          context = await f.context();
        let evicted = false;
        f.prepareImage.mockImplementation(
          async (uri, _kind, _signal, _version, options) => {
            if (!options?.localOnly) {
              f.availableImages.add(uri);
              if (uri === imageUri(4) && !evicted) {
                f.availableImages.delete(imageUri(0));
                evicted = true;
              }
            }
            if (
              options?.localOnly &&
              !f.availableImages.has(uri) &&
              missing === "throw"
            ) {
              throw new CacheReadError("unavailable");
            }
            return f.availableImages.has(uri);
          },
        );
        for (let turn = 0; turn < 3; turn++) {
          const before = f.prepareImage.mock.calls.length;
          await expect(
            prepareReadingMaterial(
              context,
              f.owner(),
              sourceId,
              revision,
              false,
            ),
          ).resolves.toEqual({ attempted: true, ready: false });
          expect(
            f.prepareImage.mock.calls
              .slice(before)
              .filter((call) => !call[4]?.localOnly).length,
          ).toBeLessThanOrEqual(2);
        }
        expect(
          f.prepareImage.mock.calls
            .filter((call) => call[4]?.localOnly)
            .map(([uri]) => uri),
        ).toEqual([imageUri(0)]);
        expect(
          await context.checkpoint(readingMaterialCheckpoint(sourceId, false)),
        ).toMatchObject({
          coverage: "partial",
          cursor: {
            textReady: true,
            assetsReady: false,
            images: 0,
            failures: 1,
          },
        });
        expect(f.availableImages.has(imageUri(4))).toBe(true);
        const saved = await context.checkpoint(
          readingMaterialCheckpoint(sourceId, false),
        );
        f.advance((saved!.cursor as { retryAt: number }).retryAt + 1);
        const beforeRepair = f.prepareImage.mock.calls.length;
        await expect(
          prepareReadingMaterial(context, f.owner(), sourceId, revision, false),
        ).resolves.toEqual({ attempted: true, ready: false });
        expect(
          f.prepareImage.mock.calls
            .slice(beforeRepair)
            .filter((call) => !call[4]?.localOnly)
            .map(([uri]) => uri),
        ).toEqual([imageUri(0), imageUri(1)]);
        expect(f.availableImages.has(imageUri(0))).toBe(true);
        expect(
          await context.checkpoint(readingMaterialCheckpoint(sourceId, false)),
        ).toMatchObject({
          coverage: "partial",
          cursor: { images: 2, failures: 0 },
        });
        await prepareReadingMaterial(
          context,
          f.owner(),
          sourceId,
          revision,
          false,
        );
        await expect(
          prepareReadingMaterial(context, f.owner(), sourceId, revision, false),
        ).resolves.toEqual({ attempted: true, ready: true });
      },
    );

    it("rejects a failed checkpoint commit and preserves the previous progress and acquired bytes", async () => {
      const f = await fixture(3),
        context = await f.context();
      await prepareReadingMaterial(
        context,
        f.owner(),
        sourceId,
        revision,
        false,
      );
      const id = readingMaterialCheckpoint(sourceId, false),
        previous = await context.checkpoint(id);
      expect(previous).toMatchObject({
        coverage: "partial",
        cursor: { images: 2 },
      });
      const apply = f.storage.apply.bind(f.storage);
      vi.spyOn(f.storage, "apply").mockImplementation(
        (currentScope, generation, batch) => {
          if (batch.checkpoint?.id === id)
            throw new Error("checkpoint-disk-full");
          return apply(currentScope, generation, batch);
        },
      );
      await expect(
        prepareReadingMaterial(context, f.owner(), sourceId, revision, false),
      ).rejects.toThrow("checkpoint-disk-full");
      expect(await context.checkpoint(id)).toEqual(previous);
      expect(f.availableImages.size).toBe(3);
      const restarted = await f.restart();
      expect(await restarted.checkpoint(id)).toEqual(previous);
    });

    it.each(["signal", "retired", "obsolete", "account-switch"] as const)(
      "propagates %s during image preparation without writing a retry checkpoint",
      async (failure) => {
        const f = await fixture(1),
          context = await f.context();
        const controller = new AbortController();
        const current =
          failure === "signal"
            ? { ...context, signal: controller.signal }
            : context;
        const error =
          failure === "retired"
            ? new LocalDataError("retired")
            : failure === "obsolete"
              ? new CacheReadError("obsolete")
              : new Error("owner-cancelled");
        f.prepareImage.mockImplementation(async () => {
          if (failure === "signal") controller.abort();
          if (failure === "account-switch") {
            f.runtime().setScope(
              createCacheScope("https://reading-material.test", "b"),
            );
            f.runtime().setScope(scope);
          }
          throw error;
        });
        await expect(
          prepareReadingMaterial(current, f.owner(), sourceId, revision, false),
        ).rejects.toBe(error);
        if (failure === "account-switch") await f.context();
        expect(
          await f.storage.checkpoint(
            scope,
            readingMaterialCheckpoint(sourceId, false),
          ),
        ).toBeNull();
        expect(
          (
            await f.storage.query(scope, {
              collection: "open-targets",
              parent: "reading:prepared",
              limit: 20,
            })
          ).records,
        ).toEqual([]);
      },
    );
  });

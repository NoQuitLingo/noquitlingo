import { afterEach, describe, expect, it, vi } from "vitest";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { apiGet, type LearningSnapshot } from "@noquitlingo/api";
import { ClientReadCache } from "../../clientCache/clientReadCache";
import { createCacheScope } from "../../clientCache/identity";
import { createMemoryCacheStorage } from "../../clientCache/memoryStorage";
import { createIndexedDbLocalDataStorage } from "../indexedDbStorage";
import { LocalDataRuntime } from "../runtime";
import { createLocalSqliteFixture } from "../testing/sqliteFixture";
import { projectedRecord, readRecord, recordObject } from "../records";
import type { PreparationRecipe } from "../contracts";
import { requestPreparationRefresh } from "../preparation";
import { registerLearning } from "./learning";
import { registerPodcastPreparation } from "./podcast";
import {
  registerReadingPreparation,
  requestReadingProgressPreparationRefresh,
} from "./reading";

vi.mock("@noquitlingo/api", async (original) => ({
  ...(await original<typeof import("@noquitlingo/api")>()),
  apiGet: vi.fn(),
}));
const cleanup: Array<() => void> = [];
const scope = createCacheScope("https://preparation.test", "a");
const initialTime = 1_800_000_000_000;
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((dispose) => dispose());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.mocked(apiGet).mockReset();
});

for (const adapter of ["sqlite", "indexeddb"] as const)
  describe(`durable preparation freshness on ${adapter}`, () => {
    async function fixture() {
      vi.stubGlobal("BroadcastChannel", undefined);
      vi.stubGlobal("IDBKeyRange", IDBKeyRange);
      const clock = vi.spyOn(Date, "now").mockReturnValue(initialTime);
      const sql =
        adapter === "sqlite" ? await createLocalSqliteFixture() : undefined;
      if (sql) cleanup.push(sql.close);
      const storage =
        sql?.storage ??
        (await createIndexedDbLocalDataStorage(new IDBFactory()));
      let old: LocalDataRuntime | undefined;
      let remove: (() => void) | undefined;
      const cache = new ClientReadCache(createMemoryCacheStorage());
      cache.setScope(scope);
      cleanup.push(() => cache.dispose());
      async function start(
        register: (runtime: LocalDataRuntime) => () => void,
      ) {
        remove?.();
        old?.dispose();
        const runtime = new LocalDataRuntime(async () => storage);
        old = runtime;
        runtime.wake = () => {};
        runtime.setScope(scope);
        const context = await runtime.context();
        const recipes = new Map<string, PreparationRecipe>();
        const actual = runtime.registerRecipe.bind(runtime);
        vi.spyOn(runtime, "registerRecipe").mockImplementation((recipe) => {
          recipes.set(recipe.id, recipe);
          return actual(recipe);
        });
        remove = register(runtime);
        runtime.setAvailable(true);
        return {
          runtime,
          context,
          run: (id: string) => recipes.get(id)!.run(context),
        };
      }
      cleanup.push(() => {
        remove?.();
        old?.dispose();
      });
      return { clock, cache, start };
    }

    it.each(["podcast", "study"] as const)(
      "retains %s success after restart, but refreshes changed inputs and due state",
      async (domain) => {
        const f = await fixture();
        let current = await f.start(registerLearning);
        const target = domain === "podcast" ? "2" : "epub:book:0";
        const row = (changed: boolean) =>
          domain === "podcast"
            ? projectedRecord(
                "resource-snapshots",
                "learning:queue:podcast:due",
                {
                  items: [
                    {
                      id: 2,
                      due_at: changed
                        ? "2027-01-01T00:00:00Z"
                        : "2026-01-01T00:00:00Z",
                    },
                  ],
                },
              )
            : projectedRecord(
                "open-targets",
                `reading:prepared:${target}`,
                { sourceId: target },
                {
                  parent: "reading:prepared",
                  revision: changed ? "revision-2" : "revision-1",
                },
              );
        await current.context.commit({
          origin: "remote",
          upserts: [row(false)],
        });
        vi.mocked(apiGet).mockImplementation(
          async () =>
            ({
              protocol_version: 3,
              learning_language: "en",
              domain,
              target,
              content_revision: "revision-1",
              basis: "sha256:" + "a".repeat(64),
              data: { eligible: true, item: { id: 2 } },
            }) satisfies LearningSnapshot as never,
        );
        const recipe =
          domain === "podcast"
            ? "learning:prepare:podcast"
            : "learning:study-material";
        await current.run(recipe);
        expect(apiGet).toHaveBeenCalledTimes(1);
        f.clock.mockReturnValue(initialTime + 5 * 60_000 + 1);
        current = await f.start(registerLearning);
        expect(await current.run(recipe)).toBe(false);
        expect(apiGet).toHaveBeenCalledTimes(1);
        await current.context.commit({
          origin: "remote",
          upserts: [row(true)],
        });
        await current.run(recipe);
        expect(apiGet).toHaveBeenCalledTimes(2);
        await requestPreparationRefresh(current.runtime, scope, ["learning"]);
        await current.run(recipe);
        expect(apiGet).toHaveBeenCalledTimes(3);
        f.clock.mockReturnValue(initialTime + 35 * 60_000 + 2);
        await current.run(recipe);
        expect(apiGet).toHaveBeenCalledTimes(4);
      },
    );

    it("keeps a complete directory fresh across restart and revisits dynamic status after a hint or expiry", async () => {
      const f = await fixture();
      const request = vi.fn(async (_path: string) =>
        Response.json({
          item_id: "book",
          document_revision: "revision-1",
          total_units: 1,
          offset: 0,
          has_more: false,
          units: [{ source_id: "epub:book:0", title: "One" }],
        }),
      );
      const register = (runtime: LocalDataRuntime) =>
        registerReadingPreparation(runtime, request, f.cache);
      let current = await f.start(register);
      await current.context.commit({
        origin: "remote",
        upserts: [
          projectedRecord("library-items", "book", {
            source_format: "epub",
            open_targets: {
              reading: {
                query: { book_id: "book" },
                document_revision: "revision-1",
              },
            },
          }),
        ],
      });
      await current.run("reading:directories");
      expect(request).toHaveBeenCalledTimes(1);
      f.clock.mockReturnValue(initialTime + 5 * 60_000 + 1);
      current = await f.start(register);
      await current.run("reading:directories");
      expect(request).toHaveBeenCalledTimes(1);
      await requestPreparationRefresh(current.runtime, scope, ["reading"]);
      await current.run("reading:directories");
      expect(request).toHaveBeenCalledTimes(2);
      f.clock.mockReturnValue(initialTime + 35 * 60_000 + 2);
      await current.run("reading:directories");
      expect(request).toHaveBeenCalledTimes(3);
      expect(
        request.mock.calls.every(([path]) => String(path).includes("offset=0")),
      ).toBe(true);
    });

    it("persists confirmed directory progress and refreshes only its Study after restart", async () => {
      const f = await fixture();
      const books = ["a", "b", "c"];
      const source = (book: string) => `epub:canonical-${book}@u38:0`;
      const request = vi.fn(async (path: string) => {
        const book = new URL(path, "https://preparation.test").searchParams
          .get("item_id")!
          .replace(".epub", "");
        return Response.json({
          item_id: `canonical-${book}`,
          document_revision: `revision-${book}`,
          total_units: 1,
          offset: 0,
          has_more: false,
          units: [
            {
              source_id: source(book),
              title: "One",
              progress_total: 3,
              reading_progress: { current_index: 1 },
            },
          ],
        });
      });
      vi.mocked(apiGet).mockImplementation(async (path) => {
        const target = decodeURIComponent(String(path).split("/").at(-1)!);
        return {
          protocol_version: 3,
          learning_language: "en",
          domain: "study",
          target,
          content_revision: `revision-${target.match(/canonical-(.)/)![1]}`,
          basis: "sha256:" + "a".repeat(64),
          data: { eligible: true },
        } satisfies LearningSnapshot as never;
      });
      const register = (runtime: LocalDataRuntime) => {
        const reading = registerReadingPreparation(runtime, request, f.cache);
        const learning = registerLearning(runtime);
        return () => {
          learning();
          reading();
        };
      };
      let current = await f.start(register);
      await current.context.commit({
        origin: "remote",
        upserts: books.flatMap((book) => [
          projectedRecord("library-items", book, {
            source_format: "epub",
            open_targets: {
              reading: {
                query: { book_id: `${book}.epub` },
                document_revision: `revision-${book}`,
              },
            },
          }),
          projectedRecord(
            "open-targets",
            `reading:prepared:${source(book)}`,
            { sourceId: source(book) },
            { parent: "reading:prepared", revision: `revision-${book}` },
          ),
        ]),
      });
      const scan = async () => {
        for (const _book of books) await current.run("reading:directories");
        for (const _book of books) await current.run("learning:study-material");
      };
      await scan();
      expect(request).toHaveBeenCalledTimes(3);
      expect(apiGet).toHaveBeenCalledTimes(3);
      f.clock.mockReturnValue(initialTime + 5 * 60_000);
      current = await f.start(register);
      await scan();
      expect(request).toHaveBeenCalledTimes(3);
      expect(apiGet).toHaveBeenCalledTimes(3);
      const accepted = {
        anchor: { kind: "sentence" as const, index: 1 },
        updatedAt: new Date(initialTime + 5 * 60_000).toISOString(),
      };
      await requestReadingProgressPreparationRefresh(current.runtime, scope, {
        sourceType: "epub",
        sourceId: source("a"),
        documentRevision: "revision-a",
        accepted,
      });
      current = await f.start(register);
      await scan();
      expect(request).toHaveBeenCalledTimes(3);
      expect(apiGet).toHaveBeenCalledTimes(4);
      expect(apiGet).toHaveBeenLastCalledWith(
        `/api/learning/local/prepare/study/${encodeURIComponent(source("a"))}`,
        expect.any(Object),
      );
      const parent = JSON.stringify(["canonical-a", "revision-a"]);
      expect(
        recordObject(
          await readRecord(
            current.context,
            "library-units",
            `${parent}:${source("a")}`,
          ),
        )?.reading_progress,
      ).toEqual({
        anchor: accepted.anchor,
        current_index: 2,
        total: 3,
        updated_at: accepted.updatedAt,
      });
      current = await f.start(register);
      await scan();
      expect(request).toHaveBeenCalledTimes(3);
      expect(apiGet).toHaveBeenCalledTimes(4);
    });

    it("reuses podcast subscriptions, recent metadata and feed heads across restart, then honors subscription changes", async () => {
      const f = await fixture();
      const request = vi.fn(async (path: string) => {
        if (path === "/api/podcast/feeds")
          return Response.json([
            { id: 1, title: "Feed", rss_url: "https://feed.test/rss" },
          ]);
        if (path.startsWith("/api/podcast/recent")) return Response.json([]);
        if (path.startsWith("/api/podcast/feed/1"))
          return Response.json({
            feed: { id: 1, title: "Feed", rss_url: "https://feed.test/rss" },
            total_episodes: 0,
            episodes: [],
          });
        throw new Error(`Unexpected podcast request ${path}`);
      });
      const register = (runtime: LocalDataRuntime) =>
        registerPodcastPreparation(runtime, request);
      let current = await f.start(register);
      const run = async () => {
        await current.run("podcast:subscriptions");
        await current.run("podcast:recent-catalog");
        // The recent snapshot ID is derived from the canonical cache resource.
        const { podcastRecentResource } =
          await import("../../clientCache/resources/podcastRecent");
        const { snapshotLocalResource } = await import("../snapshot");
        await current.run(
          snapshotLocalResource(
            "podcast",
            podcastRecentResource(request, "en-US"),
          ).id,
        );
      };
      await run();
      expect(request).toHaveBeenCalledTimes(3);
      f.clock.mockReturnValue(initialTime + 5 * 60_000 + 1);
      current = await f.start(register);
      await run();
      expect(request).toHaveBeenCalledTimes(3);
      await requestPreparationRefresh(current.runtime, scope, ["podcast"]);
      await run();
      expect(request).toHaveBeenCalledTimes(6);
      f.clock.mockReturnValue(initialTime + 35 * 60_000 + 2);
      await run();
      expect(request).toHaveBeenCalledTimes(9);
    });
  });

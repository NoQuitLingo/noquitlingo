import { afterEach, describe, expect, it, vi } from "vitest";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { CacheReadError } from "../../clientCache/errors";
import { createCacheScope } from "../../clientCache/identity";
import type { PreparationRecipe } from "../contracts";
import { createIndexedDbLocalDataStorage } from "../indexedDbStorage";
import { projectedRecord } from "../records";
import { LocalDataRuntime } from "../runtime";
import { createLocalSqliteFixture } from "../testing/sqliteFixture";
import { registerThumbnailPreparation } from "./images";

const disposers: Array<() => void> = [];
afterEach(() => {
  disposers
    .splice(0)
    .reverse()
    .forEach((dispose) => dispose());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

for (const adapter of ["sqlite", "indexeddb"] as const) {
  describe(`Thumbnail preparation on ${adapter}`, () => {
    async function fixture() {
      vi.stubGlobal("BroadcastChannel", undefined);
      vi.stubGlobal("IDBKeyRange", IDBKeyRange);
      const sql =
        adapter === "sqlite" ? await createLocalSqliteFixture() : undefined;
      if (sql) disposers.push(sql.close);
      const storage =
        sql?.storage ??
        (await createIndexedDbLocalDataStorage(new IDBFactory()));
      const scope = createCacheScope("https://thumbnails.test", "account");
      async function start() {
        const runtime = new LocalDataRuntime(async () => storage);
        runtime.setAvailable(false);
        runtime.setScope(scope);
        disposers.push(() => runtime.dispose());
        const context = await runtime.context();
        const recipes = new Map<string, PreparationRecipe>();
        vi.spyOn(runtime, "registerRecipe").mockImplementation((recipe) => {
          recipes.set(recipe.id, recipe);
          return () => recipes.delete(recipe.id);
        });
        const prepare = vi.fn().mockResolvedValue(true);
        registerThumbnailPreparation(runtime, { prepare });
        return {
          runtime,
          context,
          prepare,
          library: () => recipes.get("library:thumbnails")!.run(context),
          podcast: () => recipes.get("podcast:thumbnails")!.run(context),
        };
      }
      return { start };
    }

    it("waits for a feed update after restart and never fills gaps from older episodes", async () => {
      const { start } = await fixture();
      const first = await start();
      const feed = projectedRecord("podcast-feeds", "7", {
        image_url: "show.webp",
      });
      await first.context.commit({
        origin: "remote",
        checkpoint: {
          id: "podcast:subscriptions",
          recipe: 1,
          cursor: { ids: ["7"] },
          coverage: "complete",
          snapshot: null,
          synchronizedAt: 1,
        },
        upserts: [
          feed,
          ...[
            {
              artwork: {
                image_url: "show.webp",
                thumbnail_url: "duplicate.webp",
              },
            },
            {},
            { image_url: "three.webp" },
            { image_url: "four.webp" },
            { image_url: "five.webp" },
            { image_url: "older.webp" },
          ].map((value, i) =>
            projectedRecord("podcast-episodes", String(i + 1), value, {
              parent: "7",
            }),
          ),
        ],
      });
      first.runtime.dispose();

      const resumed = await start();
      await resumed.podcast();
      expect(resumed.prepare).not.toHaveBeenCalled();
      await resumed.context.commit({ origin: "remote", upserts: [feed] });
      // Each hit on disk completes a turn without a network acquisition.
      for (const uri of ["show.webp", "three.webp", "four.webp", "five.webp"]) {
        await resumed.podcast();
        expect(resumed.prepare).toHaveBeenCalledExactlyOnceWith(
          uri,
          "covers",
          resumed.context.signal,
          undefined,
          { localOnly: true },
        );
        resumed.prepare.mockClear();
      }
      await resumed.podcast();
      expect(resumed.prepare).not.toHaveBeenCalled();
    });

    it.each(["not-found", "unavailable"] as const)(
      "persists %s cooldown without starving later covers, and retries a new version",
      async (failure) => {
        vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
        const { start } = await fixture();
        const first = await start();
        await first.context.commit({
          origin: "remote",
          upserts: [
            projectedRecord("library-items", "a", { cover_url: "bad.webp" }),
            projectedRecord("library-items", "b", { cover_url: "good.webp" }),
          ],
        });
        first.prepare.mockRejectedValueOnce(new CacheReadError(failure));
        await expect(first.library()).resolves.toBe(true);
        first.runtime.dispose();

        const resumed = await start();
        await expect(resumed.library()).resolves.toBe(false);
        await resumed.library();
        expect(resumed.prepare.mock.calls.map(([uri]) => uri)).toEqual([
          "good.webp",
        ]);
        await resumed.context.commit({
          origin: "remote",
          upserts: [
            projectedRecord("library-items", "a", {
              cover: { thumbnail_url: "bad.webp", version: "new" },
            }),
          ],
        });
        await resumed.library();
        await resumed.library();
        expect(resumed.prepare.mock.calls.map(([uri]) => uri)).toContain(
          "bad.webp",
        );
      },
    );
  });
}

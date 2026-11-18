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
        let recipe!: PreparationRecipe;
        vi.spyOn(runtime, "registerRecipe").mockImplementation((registered) => {
          recipe = registered;
          return () => undefined;
        });
        const prepare = vi.fn().mockResolvedValue(true);
        registerThumbnailPreparation(runtime, { prepare });
        return { runtime, context, recipe, prepare };
      }
      return { start };
    }

    it("continues across persisted terminal cursors and cycles families after restart", async () => {
      const { start } = await fixture();
      const first = await start();
      await first.context.commit({
        origin: "remote",
        upserts: [
          projectedRecord("podcast-feeds", "feed", { image_url: "feed.webp" }),
          projectedRecord("podcast-episodes", "one", { image_url: "one.webp" }),
          projectedRecord("podcast-episodes", "two", { image_url: "two.webp" }),
          projectedRecord("library-items", "book", { cover_url: "book.webp" }),
        ],
      });
      await first.recipe.run(first.context);
      expect(
        (await first.context.checkpoint("library:thumbnails"))?.cursor,
      ).toEqual({ family: 1, after: null });
      first.runtime.dispose();

      const resumed = await start();
      for (let turn = 0; turn < 4; turn++)
        await resumed.recipe.run(resumed.context);
      expect(resumed.prepare.mock.calls.map(([uri]) => uri)).toEqual([
        "one.webp",
        "two.webp",
        "book.webp",
        "feed.webp",
      ]);
      expect(
        (await resumed.context.checkpoint("library:thumbnails"))?.cursor,
      ).toEqual({ family: 1, after: null });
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
            projectedRecord("podcast-feeds", "a", { image_url: "bad.webp" }),
            projectedRecord("podcast-feeds", "b", { image_url: "good.webp" }),
          ],
        });
        first.prepare.mockRejectedValueOnce(new CacheReadError(failure));
        await expect(first.recipe.run(first.context)).resolves.toBe(true);
        first.runtime.dispose();

        const resumed = await start();
        for (let turn = 0; turn < 5; turn++)
          await resumed.recipe.run(resumed.context);
        expect(new Set(resumed.prepare.mock.calls.map(([uri]) => uri))).toEqual(
          new Set(["good.webp"]),
        );
        await resumed.context.commit({
          origin: "remote",
          upserts: [
            projectedRecord("podcast-feeds", "a", {
              artwork: { thumbnail_url: "bad.webp", version: "new" },
            }),
          ],
        });
        for (let turn = 0; turn < 4; turn++)
          await resumed.recipe.run(resumed.context);
        expect(resumed.prepare.mock.calls.map(([uri]) => uri)).toContain(
          "bad.webp",
        );
      },
    );
  });
}

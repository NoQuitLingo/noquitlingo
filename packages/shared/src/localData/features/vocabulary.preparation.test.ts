import { afterEach, describe, expect, it, vi } from "vitest";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import {
  ApiError,
  apiGet,
  authService,
  userSettingsApi,
  type WordbookSummary,
} from "@lumoralingo/api";
import { createCacheScope } from "../../clientCache/identity";
import type { PreparationRecipe } from "../contracts";
import { createIndexedDbLocalDataStorage } from "../indexedDbStorage";
import { LocalDataRuntime } from "../runtime";
import { createLocalSqliteFixture } from "../testing/sqliteFixture";
import { registerVocabulary, wordbooksLocalResource } from "./vocabulary";

vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
  apiGet: vi.fn(),
}));
const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((dispose) => dispose());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.mocked(apiGet).mockReset();
});
const scope = createCacheScope("https://wordbook-preparation.test", "a");
const lifetime = (id: number) =>
  `11111111-1111-4111-8111-${String(id).padStart(12, "0")}`;
const book = (id: number, entries = 1): WordbookSummary => ({
  id,
  learning_language: "en",
  lifetime_id: lifetime(id),
  name: `Book ${id}`,
  is_active: false,
  word_count: entries,
  phrase_count: 0,
  entry_count: entries,
  created_at: "2026-10-04T00:00:00Z",
  updated_at: "2026-10-04T00:00:00Z",
});
const firstPage = Array.from({ length: 200 }, (_, index) => `word-${index}`);
const page = (
  id: number,
  words: string[],
  next: number | null = null,
  revision = "one",
) => ({
  learning_language: "en",
  book_id: id,
  book_lifetime_id: lifetime(id),
  revision,
  words,
  phrases: [],
  next_offset: next,
});

for (const adapter of ["sqlite", "indexeddb"] as const) {
  describe(`Wordbook preparation fairness on ${adapter}`, () => {
    async function fixture(books: WordbookSummary[]) {
      vi.stubGlobal("BroadcastChannel", undefined);
      vi.stubGlobal("IDBKeyRange", IDBKeyRange);
      vi.spyOn(authService, "captureLocalAdmissionGuard").mockReturnValue(
        () => true,
      );
      const sql =
        adapter === "sqlite" ? await createLocalSqliteFixture() : undefined;
      if (sql) cleanup.push(sql.close);
      const storage =
        sql?.storage ??
        (await createIndexedDbLocalDataStorage(new IDBFactory()));
      let runtime!: LocalDataRuntime;
      let unregister: (() => void) | undefined;
      let recipe: PreparationRecipe;
      async function restart() {
        unregister?.();
        runtime?.dispose();
        runtime = new LocalDataRuntime(async () => storage);
        runtime.setAvailable(false);
        runtime.setScope(scope);
        await runtime.context();
        const register = runtime.registerRecipe.bind(runtime);
        vi.spyOn(runtime, "registerRecipe").mockImplementation((value) => {
          if (value.id === "wordbooks:entries:en") recipe = value;
          return register(value);
        });
        unregister = registerVocabulary(runtime);
      }
      await restart();
      cleanup.push(() => {
        unregister?.();
        runtime.dispose();
      });
      vi.mocked(apiGet).mockResolvedValueOnce({
        learning_language: "en",
        items: books,
      });
      await wordbooksLocalResource().synchronize(await runtime.context());
      vi.mocked(apiGet).mockReset();
      return {
        storage,
        restart,
        context: () => runtime.context(),
        turn: async () => recipe.run(await runtime.context()),
      };
    }

    it("does not reuse prepared entries across recycled numeric IDs", async () => {
      const f = await fixture([book(1)]);
      vi.mocked(apiGet).mockResolvedValueOnce(page(1, ["old"]));
      await f.turn();
      const replacement = { ...book(1), lifetime_id: lifetime(2) };
      vi.mocked(apiGet).mockResolvedValueOnce({
        learning_language: "en",
        items: [replacement],
      });
      await wordbooksLocalResource().synchronize(await f.context());
      await expect(
        userSettingsApi.setWordbookActive(1, lifetime(2), true),
      ).rejects.toThrow("missing");
      vi.mocked(apiGet).mockResolvedValueOnce({
        ...page(1, ["new"]),
        book_lifetime_id: lifetime(2),
      });
      await f.turn();
      await userSettingsApi.setWordbookActive(1, lifetime(2), true);
      expect(
        (await userSettingsApi.getActiveWordbookEntries()).snapshot?.words,
      ).toEqual(["new"]);
    });

    it("passes a missing conflicted book after owner restart without discarding its intent", async () => {
      const f = await fixture([book(1), book(2)]);
      await userSettingsApi.setWordbookActive(1, lifetime(1), false);
      const [original] = await f.storage.operations(scope, 10);
      await f.storage.quarantine(scope, original.id, "conflict");
      vi.mocked(apiGet).mockImplementation(async (path) => {
        if (String(path).includes("/1/entries"))
          throw new ApiError(404, "wordbook_unavailable");
        return page(2, ["harbor"]) as never;
      });
      await expect(f.turn()).rejects.toMatchObject({ status: 404 });
      await f.restart();
      await f.turn();
      expect(apiGet).toHaveBeenLastCalledWith(
        `/api/settings/wordbooks/2/entries?learning_language=en&book_lifetime_id=${lifetime(2)}&offset=0&limit=200`,
        expect.anything(),
      );
      expect(
        await (
          await f.context()
        ).checkpoint(`wordbook:active:en:2:${lifetime(2)}`),
      ).toMatchObject({ coverage: "complete" });
      expect(
        (
          await (
            await f.context()
          ).query({ collection: "wordbooks", ids: ["book:en:1"], limit: 1 })
        ).records[0].pendingOperation,
      ).toBe(original.id);
      // The original conflict must still block the later Delete; acquisition is
      // not conflict resolution, acknowledgement, or journal cleanup.
      await userSettingsApi.deleteWordbook(1, lifetime(1));
      expect(await f.storage.operations(scope, 10)).toEqual([]);
      await userSettingsApi.setWordbookActive(2, lifetime(2), true);
      expect(
        (await userSettingsApi.getActiveWordbookEntries()).snapshot?.words,
      ).toEqual(["harbor"]);
    });

    it("rotates between books while keeping partial pages unpublished across restart", async () => {
      const f = await fixture([book(1, 201), book(2)]);
      vi.mocked(apiGet).mockImplementation(async (path) => {
        if (String(path).includes("/2/entries"))
          return page(2, ["quiet"]) as never;
        return page(
          1,
          String(path).includes("offset=200") ? ["last"] : firstPage,
          String(path).includes("offset=200") ? null : 200,
        ) as never;
      });
      expect(await f.turn()).toBe(true);
      expect(
        await (
          await f.context()
        ).checkpoint(`wordbook:active:en:1:${lifetime(1)}`),
      ).toBeNull();
      await f.restart();
      await f.turn();
      expect(
        await (
          await f.context()
        ).checkpoint(`wordbook:active:en:2:${lifetime(2)}`),
      ).toMatchObject({ coverage: "complete" });
      expect(
        await (
          await f.context()
        ).checkpoint(`wordbook:active:en:1:${lifetime(1)}`),
      ).toBeNull();
      await f.turn();
      expect(apiGet).toHaveBeenLastCalledWith(
        `/api/settings/wordbooks/1/entries?learning_language=en&book_lifetime_id=${lifetime(1)}&offset=200&limit=200&revision=one`,
        expect.anything(),
      );
      await userSettingsApi.setWordbookActive(1, lifetime(1), true);
      expect(
        (await userSettingsApi.getActiveWordbookEntries()).snapshot?.words,
      ).toEqual([...firstPage, "last"].sort());
      const requests = vi.mocked(apiGet).mock.calls.length;
      expect(await f.turn()).toBe(false);
      expect(apiGet).toHaveBeenCalledTimes(requests);
    });

    it("continues after revision conflict without publishing mixed pages", async () => {
      const f = await fixture([book(1, 201), book(2)]);
      let changed = false;
      vi.mocked(apiGet).mockImplementation(async (path) => {
        if (String(path).includes("/2/entries"))
          return page(2, ["river"]) as never;
        if (String(path).includes("offset=200")) {
          changed = true;
          throw new ApiError(409, "wordbook_revision_changed");
        }
        return page(
          1,
          changed ? ["new"] : firstPage,
          changed ? null : 200,
          changed ? "two" : "one",
        ) as never;
      });
      await f.turn();
      await f.turn();
      await expect(f.turn()).rejects.toMatchObject({ status: 409 });
      expect(
        await (
          await f.context()
        ).checkpoint(`wordbook:active:en:1:${lifetime(1)}`),
      ).toBeNull();
      expect(
        await (
          await f.context()
        ).checkpoint(`wordbook:pending:en:1:${lifetime(1)}`),
      ).toMatchObject({ snapshot: null });
      await f.restart();
      await f.turn();
      await userSettingsApi.setWordbookActive(1, lifetime(1), true);
      expect(
        (await userSettingsApi.getActiveWordbookEntries()).snapshot?.words,
      ).toEqual(["new"]);
    });
  });
}

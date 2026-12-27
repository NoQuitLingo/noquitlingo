import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { authService } from "@noquitlingo/api";
import { createCacheScope } from "../../clientCache/identity";
import { createIndexedDbLocalDataStorage } from "../indexedDbStorage";
import { LocalDataRuntime } from "../runtime";
import { createLocalSqliteFixture } from "../testing/sqliteFixture";
import { openSavedTextResult, type SavedTextRequest } from "./savedResults";
import { openVoiceHistory, voiceHistoryResource } from "./voice";

const selected = vi.hoisted(() => ({
  runtime: undefined as LocalDataRuntime | undefined,
}));
vi.mock("../runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../runtime")>()),
  getLocalDataRuntime: () => selected.runtime,
}));
const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((dispose) => dispose());
  selected.runtime = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const scope = createCacheScope("https://completed-results.test", "a");
const request: SavedTextRequest = {
  kind: "word-explanation",
  text: "word",
  sentence: "A word in context.",
  style: "concise",
  learning_language: "en",
  explanation_locale: "en-US",
};

for (const adapter of ["sqlite", "indexeddb"] as const)
  describe(`completed results on ${adapter}`, () => {
    async function fixture() {
      vi.stubGlobal("BroadcastChannel", undefined);
      vi.stubGlobal("IDBKeyRange", IDBKeyRange);
      const fetch = vi
        .fn()
        .mockRejectedValue(new Error("No provider call permitted"));
      vi.stubGlobal("fetch", fetch);
      const tokens = new Map<string, string>();
      authService.setStorage({
        getItem: (key) => tokens.get(key) ?? null,
        setItem: (key, value) => {
          tokens.set(key, value);
        },
        removeItem: (key) => {
          tokens.delete(key);
        },
      });
      authService.setSessionScope(scope);
      const directory =
        adapter === "sqlite"
          ? mkdtempSync(join(tmpdir(), "completed-results-"))
          : undefined;
      if (directory)
        cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
      const factory = new IDBFactory(),
        connections: IDBDatabase[] = [];
      const open = factory.open.bind(factory);
      if (adapter === "indexeddb")
        vi.spyOn(factory, "open").mockImplementation((name, version) => {
          const handle = open(name, version);
          handle.addEventListener("success", () =>
            connections.push(handle.result),
          );
          return handle;
        });
      let close = () => {};
      async function reopen() {
        selected.runtime?.dispose();
        close();
        const sql = directory
          ? await createLocalSqliteFixture(
              join(directory, "client-data.sqlite"),
            )
          : undefined;
        const storage =
          sql?.storage ?? (await createIndexedDbLocalDataStorage(factory));
        const connection = connections.at(-1);
        let closed = false;
        close = () => {
          if (closed) return;
          closed = true;
          if (sql) sql.close();
          else connection!.close();
        };
        cleanup.push(close);
        const runtime = new LocalDataRuntime(async () => storage);
        runtime.setAvailable(false);
        runtime.setScope(scope);
        await runtime.context();
        cleanup.push(() => runtime.dispose());
        selected.runtime = runtime;
        return runtime;
      }
      await reopen();
      return { reopen, fetch, runtime: () => selected.runtime! };
    }

    it("restores terminal text after real close/reopen and keeps locale/context identities distinct", async () => {
      const f = await fixture();
      const owner = (await openSavedTextResult(request))!;
      expect(await owner.read()).toBeNull();
      await owner.save("Saved completed explanation");
      await f.reopen();
      expect(await (await openSavedTextResult(request))!.read()).toBe(
        "Saved completed explanation",
      );
      expect(
        await (await openSavedTextResult({
          ...request,
          content_language: "und",
        }))!.read(),
      ).toBe("Saved completed explanation");
      expect(
        await (await openSavedTextResult({
          ...request,
          content_language: "en-GB",
        }))!.read(),
      ).toBeNull();
      expect(
        await (await openSavedTextResult({
          ...request,
          explanation_locale: "ja-JP",
        }))!.read(),
      ).toBeNull();
      expect(
        await (await openSavedTextResult({
          ...request,
          sentence: "Different context.",
        }))!.read(),
      ).toBeNull();
      await expect(
        owner.save("Old owner must not overwrite"),
      ).rejects.toMatchObject({ code: "retired" });
      expect(f.fetch).not.toHaveBeenCalled();
    });

    it("keeps local reads/writes through credential expiry and fences A -> B -> A", async () => {
      const f = await fixture();
      const owner = (await openSavedTextResult(request))!;
      await owner.save("Already saved");
      await authService.clearTokens("expired");
      expect(await owner.read()).toBe("Already saved");
      await owner.save("Still admitted locally");
      const other = createCacheScope("https://completed-results.test", "b");
      authService.setSessionScope(other);
      f.runtime().setScope(other);
      await f.runtime().context();
      authService.setSessionScope(scope);
      f.runtime().setScope(scope);
      await f.runtime().context();
      await expect(owner.save("Late A result")).rejects.toMatchObject({
        code: "retired",
      });
      expect(await (await openSavedTextResult(request))!.read()).toBe(
        "Still admitted locally",
      );
      expect(f.fetch).not.toHaveBeenCalled();
    });

    it("restores final voice text without replaying audio/provider work and rejects partial/invalid rows", async () => {
      const f = await fixture();
      const owner = (await openVoiceHistory("conversation"))!;
      const row = {
        id: "turn-1",
        role: "user" as const,
        text: "Final transcript",
      };
      await owner.save(row);
      await owner.save(row);
      await expect(
        owner.save({ ...row, id: "partial", text: " " }),
      ).rejects.toMatchObject({ code: "invalid-data" });
      await authService.clearTokens("expired");
      await owner.save({
        id: "turn-2",
        role: "assistant",
        text: "Final reply",
      });
      await f.reopen();
      const saved = await voiceHistoryResource("conversation").read(
        await f.runtime().context(),
      );
      expect(saved.complete).toBe(true);
      expect(saved.data).toHaveLength(2);
      expect(saved.data).toEqual(
        expect.arrayContaining([
          row,
          { id: "turn-2", role: "assistant", text: "Final reply" },
        ]),
      );
      expect(
        (
          await voiceHistoryResource("practice").read(
            await f.runtime().context(),
          )
        ).data,
      ).toEqual([]);
      const reopened = (await openVoiceHistory("conversation"))!;
      await authService.clearTokens("logout");
      await expect(reopened.save(row)).rejects.toMatchObject({
        code: "retired",
      });
      expect(f.fetch).not.toHaveBeenCalled();
    });
  });

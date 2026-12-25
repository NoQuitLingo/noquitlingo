import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { authService, publishApiMutation } from "@noquitlingo/api";
import { ClientReadCache } from "../../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../../clientCache/memoryStorage";
import { createCacheScope } from "../../clientCache/identity";
import type { LocalBatch, PreparationRecipe } from "../contracts";
import { localBatchChanges, localChangeAffectsResource } from "../changes";
import { bindLocalDataRuntime } from "../runtime";
import { projectedRecord } from "../records";
import { createLocalSqliteFixture } from "../testing/sqliteFixture";
import { registerLibraryPreparation } from "./library";
import {
  AUDIOBOOK_SHELF_ID,
  COMIC_SHELF_ID,
  COMIC_DISPLAY_STATE_ID,
  audiobookShelfLocalResource,
  comicShelfLocalResource,
  comicDisplayStateLocalResource,
} from "./libraryCatalog";

const origin = "https://media-shelf.test";
const scope = createCacheScope(origin, "alice")!;
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
  authService.setSessionScope(null);
  vi.restoreAllMocks();
});
async function fixture(
  request: (path: string, init: RequestInit) => Promise<Response>,
) {
  const folder = await mkdtemp(join(tmpdir(), "noquitlingo-media-shelves-"));
  const file = join(folder, "business.sqlite");
  let sql = await createLocalSqliteFixture(file);
  let cache: ClientReadCache;
  let runtime: ReturnType<typeof bindLocalDataRuntime>;
  let unregister = () => {};
  const recipes = new Map<string, PreparationRecipe>();
  async function open(available: boolean) {
    cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope(scope);
    authService.setBaseUrl(origin);
    authService.setSessionScope(scope);
    runtime = bindLocalDataRuntime(cache, async () => sql.storage);
    // Deterministic tests run the registered recipe itself, without idle timers.
    vi.spyOn(runtime, "wake").mockImplementation(() => undefined);
    await runtime.context();
    runtime.setAvailable(available);
    recipes.clear();
    const register = runtime.registerRecipe.bind(runtime);
    vi.spyOn(runtime, "registerRecipe").mockImplementation((recipe) => {
      recipes.set(recipe.id, recipe);
      return register(recipe);
    });
    unregister = registerLibraryPreparation(runtime, request);
  }
  await open(true);
  const f = {
    get cache() {
      return cache;
    },
    get runtime() {
      return runtime;
    },
    get storage() {
      return sql.storage;
    },
    recipes,
    async reopen(available = false) {
      unregister();
      runtime.dispose();
      cache.dispose();
      sql.close();
      sql = await createLocalSqliteFixture(file);
      await open(available);
    },
  };
  cleanup.push(async () => {
    unregister();
    runtime.dispose();
    cache.dispose();
    sql.close();
    await rm(folder, { recursive: true, force: true });
  });
  return f;
}
const book = (index: number) => ({
  id: `book-${index}`,
  title: `Book ${index}`,
  author: "Author",
  publisher: "Publisher",
  description: "Useful metadata",
  language: "en",
  cover_image_url: `/api/content/audiobook/books/book-${index}/cover?v=sha256%3Arevision`,
  track_count: index === 2 ? 343 : 2,
  has_subtitles: false,
  transcript_status: "none",
  canonical_id: `edition-${index}`,
  managed: index % 3 === 0,
  subscribed: index % 3 === 2,
  provenance_label: index % 3 === 2 ? "RSS" : "Managed library",
  feed_id: index % 3 === 2 ? 42 : null,
  source_kind:
    index % 3 === 2 ? "rss" : index % 3 === 0 ? "managed" : "operator",
});
const comic = (index = 1) => ({
  id: `comic-${index}`,
  source_id: `comic:comic-${index}:0`,
  title: `Comic ${index}`,
  format: "cbz",
  page_count: 10,
  thumbnail_url: `/api/content/asset?source_id=comic%3Acomic-${index}%3A0&path=cover-thumb&v=revision`,
  metadata: { error: "/private/provider-secret" },
  provider_job: { status: "processing" },
  progress: {
    source_id: `comic:comic-${index}:0`,
    source_type: "comic",
    anchor: { kind: "page", index: 4 },
    is_completed: false,
    updated_at: "2026-10-01T00:00:00Z",
    completed_at: null,
  },
});
function audiobookTransport(
  items: ReturnType<typeof book>[],
  sizes: number[] = [],
) {
  return vi.fn(async (path: string, init: RequestInit) => {
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const url = new URL(path, origin);
    expect(url.pathname).toBe("/api/content/audiobook/library");
    const offset = Number(url.searchParams.get("offset")),
      limit = Number(url.searchParams.get("limit"));
    expect(limit).toBe(50);
    const size = sizes.shift() ?? limit;
    return Response.json({
      items: items.slice(offset, offset + size),
      total: items.length,
      limit,
      offset,
    });
  });
}
const offsets = (request: ReturnType<typeof audiobookTransport>) =>
  request.mock.calls.map(([path]) =>
    Number(new URL(path, origin).searchParams.get("offset")),
  );

describe("dedicated SQL media shelves", () => {
  it.each([
    audiobookShelfLocalResource,
    comicShelfLocalResource,
    comicDisplayStateLocalResource,
  ])(
    "observes publication and access markers, not background staging (%#)",
    (createResource) => {
      const resource = createResource(vi.fn());
      const observes = (batch: LocalBatch) => {
        const change = {
          scope,
          generation: 1,
          kind: "commit" as const,
          collections: [
            ...new Set(
              [...(batch.upserts ?? []), ...(batch.removals ?? [])].map(
                (row) => row.collection,
              ),
            ),
          ],
          ...localBatchChanges(batch),
        };
        return (
          localChangeAffectsResource(resource, change) &&
          resource.shouldReread?.(change) !== false
        );
      };
      const checkpoint = (id: string): LocalBatch => ({
        origin: "remote",
        checkpoint: {
          id,
          recipe: 1,
          cursor: null,
          coverage: "complete",
          snapshot: "published",
          synchronizedAt: 1,
        },
      });
      expect(observes(checkpoint("podcast:prepare-feeds"))).toBe(false);
      expect(observes(checkpoint(resource.id))).toBe(true);
      expect(
        observes({
          origin: "remote",
          upserts: [projectedRecord("library-items", "1", { title: "Book" })],
        }),
      ).toBe(false);
      expect(
        observes({
          origin: "remote",
          upserts: [
            projectedRecord(
              "library-items",
              `${resource.id}:new-run:item:key`,
              {},
            ),
            projectedRecord(
              "library-memberships",
              `${resource.id}:new-run:member:0`,
              {},
            ),
          ],
        }),
      ).toBe(false);
      expect(
        observes({
          origin: "remote",
          removals: [
            {
              collection: "library-items",
              id: `${resource.id}:old-run:item:key`,
            },
          ],
        }),
      ).toBe(false);
      for (const marker of ["admission", "removed:key"]) {
        expect(
          observes({
            origin: "remote",
            upserts: [
              projectedRecord(
                "library-memberships",
                `${resource.id}:${marker}`,
                {},
              ),
            ],
          }),
        ).toBe(true);
        expect(
          observes({
            origin: "remote",
            removals: [
              {
                collection: "library-memberships",
                id: `${resource.id}:${marker}`,
              },
            ],
          }),
        ).toBe(true);
      }
      expect(
        resource.shouldReread?.({
          scope,
          generation: 1,
          kind: "commit",
          collections: ["library-items"],
        }),
      ).toBe(true);
    },
  );

  it("stores >200 audiobook cards through successive short pages, preserving richer semantics after SQL close/reopen and NEW cache", async () => {
    const items = Array.from({ length: 205 }, (_, index) => book(index));
    const request = audiobookTransport(items, [2, 50, 50, 50, 50, 3]);
    const f = await fixture(request);
    const sourceRow = projectedRecord("library-items", "42", {
      item_id: "source-owner",
      title: "Source row",
    });
    const chapterRow = projectedRecord(
      "library-items",
      "audio-book:existing-owner",
      { book: { id: "book-2" }, pages: [] },
    );
    await (
      await f.runtime.context()
    ).commit({ origin: "remote", upserts: [sourceRow, chapterRow] });
    const resource = audiobookShelfLocalResource(request);
    await f.runtime.synchronize(resource);
    expect(offsets(request)).toEqual([0, 2, 52, 102, 152, 202]);
    expect(await resource.read(await f.runtime.context())).toMatchObject({
      complete: true,
      data: { items, total: 205 },
    });
    const oldCache = f.cache;
    await f.reopen();
    expect(f.cache).not.toBe(oldCache);
    request.mockRejectedValue(new TypeError("offline"));
    const restored = await resource.read(await f.runtime.context());
    expect(restored.data?.items).toEqual(items);
    expect(restored.complete).toBe(true);
    expect(request).toHaveBeenCalledTimes(6);
    const preserved = new Map(
      (
        await (
          await f.runtime.context()
        ).query({
          collection: "library-items",
          ids: [sourceRow.id, chapterRow.id],
          limit: 2,
        })
      ).records.map((row) => [row.id, row.value]),
    );
    expect(preserved.get(sourceRow.id)).toEqual(sourceRow.value);
    expect(preserved.get(chapterRow.id)).toEqual(chapterRow.value);
    expect(
      await (await f.runtime.context()).checkpoint(AUDIOBOOK_SHELF_ID),
    ).toMatchObject({
      coverage: "complete",
      cursor: { total: 205, received: 205 },
    });
  });

  it("keeps managed RSS semantics and distinct source-kind identities instead of inferring provenance from managed", async () => {
    const rss = {
      ...book(2),
      id: "same-book-id",
      managed: true,
      subscribed: true,
      feed_id: 3,
      track_count: 343,
      provenance_label: "BBC · RSS",
      source_kind: "rss",
      cover_image_url: "/api/content/audiobook/books/same-book-id/cover",
    };
    const managed = { ...book(0), id: "same-book-id", source_kind: "managed" };
    const request = audiobookTransport([managed, rss]);
    const f = await fixture(request),
      resource = audiobookShelfLocalResource(request);
    await f.runtime.synchronize(resource);
    await f.reopen();
    expect(
      (await resource.read(await f.runtime.context())).data?.items,
    ).toEqual([managed, rss]);
  });

  it("ordinary registerLibraryPreparation recipes acquire one page per turn and resume a short first batch after restart", async () => {
    const request = audiobookTransport(
      [book(0), book(1), book(2), book(3), book(4)],
      [2, 1, 2],
    );
    const f = await fixture(request);
    expect([...f.recipes.keys()]).toEqual(
      expect.arrayContaining([
        AUDIOBOOK_SHELF_ID,
        COMIC_SHELF_ID,
        COMIC_DISPLAY_STATE_ID,
      ]),
    );
    const resource = audiobookShelfLocalResource(request);
    expect(
      await f.recipes.get(AUDIOBOOK_SHELF_ID)!.run(await f.runtime.context()),
    ).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    expect(await resource.read(await f.runtime.context())).toMatchObject({
      complete: false,
      data: { items: [book(0), book(1)], total: 5 },
    });
    await f.reopen(true);
    expect(
      await f.recipes.get(AUDIOBOOK_SHELF_ID)!.run(await f.runtime.context()),
    ).toBe(true);
    expect(
      await f.recipes.get(AUDIOBOOK_SHELF_ID)!.run(await f.runtime.context()),
    ).toBe(false);
    expect(offsets(request)).toEqual([0, 2, 3]);
    expect((await resource.read(await f.runtime.context())).complete).toBe(
      true,
    );
  });

  it("publishes removed membership only after a whole replacement commits; transients and malformed replacements retain metadata", async () => {
    const request = audiobookTransport([book(0), book(1), book(2)]);
    const f = await fixture(request),
      resource = audiobookShelfLocalResource(request);
    await f.runtime.synchronize(resource);
    const previous = (await resource.read(await f.runtime.context())).data;
    for (const replacement of [
      new Response(null, { status: 503 }),
      Response.json({ items: [], total: 3, limit: 50, offset: 0 }),
      Response.json({ items: [book(0)], total: 1, limit: 50, offset: 1 }),
    ]) {
      request.mockResolvedValueOnce(replacement);
      await expect(f.runtime.synchronize(resource, true)).rejects.toBeDefined();
      expect((await resource.read(await f.runtime.context())).data).toEqual(
        previous,
      );
    }
    request.mockImplementation(audiobookTransport([book(2)]));
    await f.runtime.synchronize(resource, true);
    expect(await resource.read(await f.runtime.context())).toMatchObject({
      complete: true,
      data: { items: [book(2)], total: 1 },
    });
    await f.reopen();
    expect(
      (await resource.read(await f.runtime.context())).data?.items,
    ).toEqual([book(2)]);
  });

  it("verifies multi-page replacement membership before withdrawing missing rows, including short verification pages", async () => {
    const request = audiobookTransport([book(0), book(1), book(2)]);
    const f = await fixture(request),
      resource = audiobookShelfLocalResource(request);
    await f.runtime.synchronize(resource);
    const newItems = [book(0), book(3), book(4), book(5)];
    const replacement = audiobookTransport(newItems, [2, 1, 1, 1, 2, 1]);
    request.mockImplementation(replacement);
    await f.runtime.synchronize(resource, true);
    expect(offsets(replacement)).toEqual([0, 2, 3, 0, 1, 3]);
    expect(
      (await resource.read(await f.runtime.context())).data?.items,
    ).toEqual(newItems);
  });

  it("refuses moving or overlapping pages and keeps the prior complete shelf", async () => {
    const request = audiobookTransport([book(0), book(1), book(2)]);
    const f = await fixture(request),
      resource = audiobookShelfLocalResource(request);
    await f.runtime.synchronize(resource);
    const prior = (await resource.read(await f.runtime.context())).data;
    request.mockImplementationOnce(
      audiobookTransport([book(3), book(4), book(5)], [1]),
    );
    request.mockResolvedValueOnce(
      Response.json({ items: [book(3)], total: 3, limit: 50, offset: 1 }),
    );
    await expect(f.runtime.synchronize(resource, true)).rejects.toMatchObject({
      code: "invalid-response",
    });
    expect((await resource.read(await f.runtime.context())).data).toEqual(
      prior,
    );
    const moving = audiobookTransport([book(3), book(4), book(5)], [1, 1, 1]);
    request.mockImplementation(moving);
    request
      .mockImplementationOnce(moving)
      .mockImplementationOnce(moving)
      .mockImplementationOnce(moving)
      .mockResolvedValueOnce(
        Response.json({
          items: [book(5), book(4), book(3)],
          total: 3,
          limit: 50,
          offset: 0,
        }),
      );
    await expect(f.runtime.synchronize(resource, true)).rejects.toMatchObject({
      code: "invalid-response",
    });
    expect((await resource.read(await f.runtime.context())).data).toEqual(
      prior,
    );
  });

  it.each([403, 404, 410])(
    "persists precise audiobook denial %s through restart without withdrawing Comic and requires explicit retry",
    async (status) => {
      const request = audiobookTransport([book(0)]);
      const f = await fixture(request),
        audio = audiobookShelfLocalResource(request);
      const comicRequest = vi.fn(async () =>
        Response.json({ items: [comic()] }),
      );
      const core = comicShelfLocalResource(comicRequest),
        state = comicDisplayStateLocalResource(comicRequest);
      await f.runtime.synchronize(audio);
      await f.runtime.synchronize(core);
      await f.runtime.synchronize(state);
      request.mockResolvedValueOnce(new Response(null, { status }));
      await expect(f.runtime.synchronize(audio, true)).rejects.toBeDefined();
      await expect(audio.read(await f.runtime.context())).rejects.toMatchObject(
        { code: "restricted" },
      );
      expect(
        (await core.read(await f.runtime.context())).data?.items,
      ).toHaveLength(1);
      expect(
        (await state.read(await f.runtime.context())).data?.items[0].progress
          ?.anchor,
      ).toEqual({ kind: "page", index: 4 });
      const calls = request.mock.calls.length;
      await f.reopen(true);
      await expect(audio.read(await f.runtime.context())).rejects.toMatchObject(
        { code: "restricted" },
      );
      await expect(f.runtime.synchronize(audio)).rejects.toMatchObject({
        code: "restricted",
      });
      expect(request).toHaveBeenCalledTimes(calls);
      await f.runtime.synchronize(audio, true);
      expect((await audio.read(await f.runtime.context())).data?.items).toEqual(
        [book(0)],
      );
    },
  );

  it.each([401, 503])(
    "does not withdraw durable admission on HTTP %s",
    async (status) => {
      const request = audiobookTransport([book(0)]);
      const f = await fixture(request),
        resource = audiobookShelfLocalResource(request);
      await f.runtime.synchronize(resource);
      request.mockResolvedValueOnce(new Response(null, { status }));
      await expect(f.runtime.synchronize(resource, true)).rejects.toBeDefined();
      await f.reopen();
      expect(
        (await resource.read(await f.runtime.context())).data?.items,
      ).toEqual([book(0)]);
    },
  );

  it("keeps normalized Comic core separate from persisted display hints, never reader resume authority", async () => {
    const request = vi.fn(async () => Response.json({ items: [comic()] }));
    const f = await fixture(request),
      core = comicShelfLocalResource(request),
      state = comicDisplayStateLocalResource(request);
    await f.runtime.synchronize(core);
    await f.runtime.synchronize(state);
    expect(
      JSON.stringify((await core.read(await f.runtime.context())).data),
    ).not.toMatch(/progress|provider-secret|provider_job/);
    expect(
      (await state.read(await f.runtime.context())).data?.items[0].progress
        ?.anchor,
    ).toEqual({ kind: "page", index: 4 });
    expect(
      (
        await (
          await f.runtime.context()
        ).query({ collection: "open-targets", limit: 10 })
      ).records,
    ).toEqual([]);
    request.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await expect(f.runtime.synchronize(state, true)).rejects.toBeDefined();
    await f.reopen();
    expect(
      (await core.read(await f.runtime.context())).data?.items,
    ).toMatchObject([
      { title: "Comic 1", metadata: { problem_label: "unreadable" } },
    ]);
    await expect(state.read(await f.runtime.context())).rejects.toMatchObject({
      code: "restricted",
    });
    f.runtime.setAvailable(true);
    request.mockResolvedValueOnce(Response.json({ items: [comic(2)] }));
    await f.runtime.synchronize(core, true);
    expect(
      (await core.read(await f.runtime.context())).data?.items.map(
        (row) => row.id,
      ),
    ).toEqual(["comic-2"]);
  });

  it("an explicit Library Entry deletion durably hides only its dedicated membership and fences an older response", async () => {
    const request = audiobookTransport([book(0), book(1), book(2)]);
    const f = await fixture(request),
      resource = audiobookShelfLocalResource(request);
    await f.runtime.synchronize(resource);
    let release!: (value: Response) => void;
    request.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    const old = f.runtime.synchronize(resource, true);
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    publishApiMutation(
      scope,
      "DELETE",
      "/api/content/library-entries/audiobook/book-0",
    );
    await vi.waitFor(async () =>
      expect(
        (await resource.read(await f.runtime.context())).data?.items.map(
          (row) => row.id,
        ),
      ).toEqual(["book-1", "book-2"]),
    );
    release(
      Response.json({
        items: [book(0), book(1), book(2)],
        total: 3,
        limit: 50,
        offset: 0,
      }),
    );
    await expect(old).rejects.toMatchObject({ code: "conflict" });
    await f.reopen();
    expect(
      (await resource.read(await f.runtime.context())).data?.items.map(
        (row) => row.id,
      ),
    ).toEqual(["book-1", "book-2"]);
    f.runtime.setAvailable(true);
    request.mockImplementation(audiobookTransport([book(1), book(2)]));
    await f.runtime.synchronize(resource, true);
    expect(
      (await resource.read(await f.runtime.context())).data?.items.map(
        (row) => row.id,
      ),
    ).toEqual(["book-1", "book-2"]);
  });

  it.each([200, 403])(
    "fences a late %s acquisition across A-to-B-to-A",
    async (status) => {
      const request = audiobookTransport([book(0)]);
      const f = await fixture(request),
        resource = audiobookShelfLocalResource(request);
      await f.runtime.synchronize(resource);
      let release!: (value: Response) => void;
      request.mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            release = resolve;
          }),
      );
      const old = f.runtime.synchronize(resource, true);
      await vi.waitFor(() => expect(release).toBeTypeOf("function"));
      f.cache.setScope(createCacheScope(origin, "bob"));
      await f.runtime.context();
      expect(
        (await resource.read(await f.runtime.context())).data,
      ).toBeUndefined();
      f.cache.setScope(scope);
      await f.runtime.context();
      const current = { ...book(1), title: "Current A" };
      request.mockImplementation(audiobookTransport([current]));
      await f.runtime.synchronize(resource, true);
      release(
        status === 403
          ? new Response(null, { status })
          : Response.json({ items: [book(2)], total: 1, limit: 50, offset: 0 }),
      );
      await old.catch(() => undefined);
      expect(
        (await resource.read(await f.runtime.context())).data?.items,
      ).toEqual([current]);
    },
  );
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { createCacheScope } from "../../clientCache/identity";
import { LocalDataRuntime } from "../runtime";
import { createLocalSqliteFixture } from "../testing/sqliteFixture";
import { readingBookLocalResource } from "./readingBook";
import {
  libraryDirectoryLocalResource,
  libraryPageLocalResource,
  refreshLibraryCoverMetadata,
  synchronizeLibraryPage,
} from "./library";

const sourceId = "builtin:reading:local";
const scope = createCacheScope("https://library-continuation.test", "alice");
const checkpointId = JSON.stringify(["library", sourceId, null]);
const cleanup: Array<() => void> = [];
afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((fn) => fn()),
);

async function fixture() {
  const sql = await createLocalSqliteFixture();
  cleanup.push(sql.close);
  const start = async () => {
    const runtime = new LocalDataRuntime(async () => sql.storage);
    runtime.setAvailable(false);
    runtime.setScope(scope);
    cleanup.push(() => runtime.dispose());
    return { runtime, context: await runtime.context() };
  };
  return { start };
}
const item = (index: number) => ({
  item_db_id: index + 1,
  item_id: `epub:book-${index}:0`,
  title: `Book ${index}`,
  item_type: "epub",
  mode_capabilities: { reading: "native" },
});
function transport(sizes: number[], total: number) {
  return vi.fn(async (path: string, _init: RequestInit) => {
    const query = new URL(path, "https://library-continuation.test")
      .searchParams;
    const offset = Number(query.get("items_offset"));
    const size = sizes.shift() ?? 0;
    return Response.json({
      sources: [
        {
          source_db_id: 1,
          source_id: sourceId,
          source_type: "reading",
          title: "Reading",
          items: Array.from({ length: size }, (_, index) =>
            item(offset + index),
          ),
          item_count: total,
          items_offset: offset,
          items_limit: 50,
          has_more_items: offset + size < total,
        },
      ],
    });
  });
}

describe("committed library continuation", () => {
  it.each([false, true])(
    "repairs only existing cover fields and respects a concurrent removal (%s)",
    async (removed) => {
      const run = await (await fixture()).start();
      await synchronizeLibraryPage(run.context, transport([1], 1), {
        sourceId,
        locale: "en-US",
      });
      const before = await run.context.checkpoint(checkpointId);
      const response = await transport([2], 2)("?items_offset=0", {});
      const body = await response.json();
      body.sources[0].items.forEach((book: Record<string, unknown>) => {
        book.title = "Do not replace unrelated metadata";
        book.cover = {
          thumbnail_url: `/api/content/delivery/cover/${book.item_db_id}/cover-thumb?v=new`,
          image_url: null,
          version: "new",
        };
      });
      const context = {
        ...run.context,
        commit: async (change: Parameters<typeof run.context.commit>[0]) => {
          if (removed)
            await run.context.commit({
              origin: "remote",
              checkpoint: {
                id: "library:removals",
                recipe: 1,
                cursor: null,
                coverage: "complete",
                snapshot: "withdrawn",
                synchronizedAt: Date.now(),
              },
            });
          return run.context.commit(change);
        },
      };
      const refresh = refreshLibraryCoverMetadata(
        context,
        async () => Response.json(body),
        { sourceId, locale: "en-US", offset: 0 },
      );
      if (removed)
        await expect(refresh).rejects.toMatchObject({ code: "conflict" });
      else await refresh;
      const saved = await libraryPageLocalResource(transport([], 0), {
        sourceId,
        locale: "en-US",
        limit: 2,
      }).read(run.context);
      expect(saved.data?.source?.items).toHaveLength(1);
      expect(saved.data?.source?.items[0].title).toBe("Book 0");
      expect(saved.data?.source?.items[0].cover?.version).toBe(
        removed ? undefined : "new",
      );
      expect(await run.context.checkpoint(checkpointId)).toEqual(before);
      expect(
        (
          await run.context.query({
            collection: "library-items",
            ids: ["2"],
            limit: 1,
          })
        ).records,
      ).toEqual([]);
    },
  );

  it("acquires a full EPUB collection with canonical and filename pointers within atomic write limits", async () => {
    const run = await (await fixture()).start();
    const collectionKey = "intent:series:1";
    const books = Array.from({ length: 80 }, (_, index) => ({
      ...item(index),
      content_revision: "rev1",
      open_targets: {
        reading: {
          path: "/reading",
          query: { book_id: `book-${index}.epub` },
          canonical_source_id: item(index).item_id,
          document_revision: "rev1",
        },
      },
    }));
    const request = vi.fn(async (path: string) => {
      const query = new URL(path, "https://library-continuation.test")
        .searchParams;
      expect(query.get("collection_key")).toBe(collectionKey);
      const offset = Number(query.get("items_offset"));
      const limit = Number(query.get("items_limit"));
      const items = books.slice(offset, offset + limit);
      return Response.json({
        sources: [
          {
            source_db_id: 1,
            source_id: sourceId,
            source_type: "reading",
            title: "Reading",
            items,
            item_count: 80,
            items_offset: offset,
            items_limit: limit,
            has_more_items: offset + items.length < 80,
          },
        ],
      });
    });
    const options = { sourceId, collectionKey, locale: "en-US" };
    expect(await synchronizeLibraryPage(run.context, request, options)).toBe(
      true,
    );
    expect(await synchronizeLibraryPage(run.context, request, options)).toBe(
      false,
    );
    const saved = await libraryPageLocalResource(request, {
      ...options,
      limit: 80,
    }).read(run.context);
    expect(saved.complete).toBe(true);
    expect(saved.data?.source?.items.map((row) => row.item_db_id)).toEqual(
      Array.from({ length: 80 }, (_, index) => index + 1),
    );
    for (const identity of ["epub:book-79:0", "book-79.epub"])
      expect(
        (await readingBookLocalResource(request, identity).read(run.context))
          .data?.item_db_id,
      ).toBe(80);
  });

  it.each([null, "manual:books"])(
    "keeps a shelf unknown when only its directory metadata is committed (collection=%s)",
    async (collectionKey) => {
      const run = await (await fixture()).start();
      const request = transport([0], 262);
      const directory = libraryDirectoryLocalResource(request, "en-US");
      await directory.synchronize(run.context);
      expect(await directory.read(run.context)).toMatchObject({
        complete: true,
        data: { sources: [{ item_count: 262 }] },
      });
      expect(
        await libraryPageLocalResource(request, {
          sourceId,
          collectionKey,
          locale: "en-US",
          limit: 36,
        }).read(run.context),
      ).toEqual({ complete: false });
    },
  );

  it("retains the paged reader for large windows and adapters without snapshots", async () => {
    const run = await (await fixture()).start();
    const request = transport([3], 3);
    await synchronizeLibraryPage(run.context, request, {
      sourceId,
      locale: "en-US",
    });
    const snapshot = vi.spyOn(run.context, "libraryPageSnapshot");
    for (const [context, limit] of [
      [run.context, 201],
      [{ ...run.context, libraryPageSnapshot: undefined }, 3],
    ] as const) {
      const saved = await libraryPageLocalResource(request, {
        sourceId,
        locale: "en-US",
        limit,
      }).read(context);
      expect(saved.complete).toBe(true);
      expect(saved.data?.source?.items.map((row) => row.item_db_id)).toEqual([
        1, 2, 3,
      ]);
    }
    expect(snapshot).not.toHaveBeenCalled();
    const failure = new Error("storage unavailable");
    snapshot.mockRejectedValueOnce(failure);
    const query = vi.spyOn(run.context, "query");
    await expect(
      libraryPageLocalResource(request, {
        sourceId,
        locale: "en-US",
        limit: 3,
      }).read(run.context),
    ).rejects.toBe(failure);
    expect(query).not.toHaveBeenCalled();
  });

  it("keeps zero-match local search usable within an acquired partial catalog", async () => {
    const run = await (await fixture()).start();
    const request = transport([2], 5);
    await synchronizeLibraryPage(run.context, request, {
      sourceId,
      locale: "en-US",
    });
    expect(
      await libraryPageLocalResource(request, {
        sourceId,
        locale: "en-US",
        limit: 36,
        search: "no matching title",
      }).read(run.context),
    ).toMatchObject({
      complete: false,
      data: { source: { items: [], item_count: 5 }, hasMoreRemote: true },
    });
  });

  it("does not publish an empty shelf until an empty acquisition attests completion", async () => {
    const run = await (await fixture()).start();
    const request = transport([0], 1);
    const resource = libraryPageLocalResource(request, {
      sourceId,
      locale: "en-US",
      limit: 36,
    });
    await synchronizeLibraryPage(run.context, request, {
      sourceId,
      locale: "en-US",
    });
    expect(await resource.read(run.context)).toEqual({ complete: false });

    await synchronizeLibraryPage(run.context, transport([0], 0), {
      sourceId,
      locale: "en-US",
      head: true,
    });
    expect(await resource.read(run.context)).toMatchObject({
      complete: true,
      data: {
        source: { item_count: 0, items: [] },
        hasMoreLocal: false,
        hasMoreRemote: false,
      },
    });
  });
  it("searches advertised format and relative folder names from committed SQL after reopening", async () => {
    const f = await fixture();
    let run = await f.start();
    const request = vi.fn(async () =>
      Response.json({
        sources: [
          {
            source_db_id: 1,
            source_id: sourceId,
            source_type: "reading",
            title: "Reading",
            items: [
              {
                ...item(0),
                title: "Document",
                source_format: "pdf",
                library_folder: {
                  root_kind: "reading",
                  folder_key: "shelf",
                  rel_path: "Travel/Document.pdf",
                  parent_dirs: ["Travel"],
                },
              },
              { ...item(1), source_format: "epub" },
            ],
            item_count: 2,
            items_offset: 0,
            items_limit: 50,
            has_more_items: false,
          },
        ],
      }),
    );
    await synchronizeLibraryPage(run.context, request, {
      sourceId,
      locale: "en-US",
    });
    run.runtime.dispose();
    run = await f.start();
    request.mockRejectedValue(new TypeError("offline"));
    for (const search of ["PDF", " travel "]) {
      const saved = await libraryPageLocalResource(request, {
        sourceId,
        locale: "en-US",
        limit: 50,
        search,
      }).read(run.context);
      expect(saved.data?.source?.items.map((row) => row.title)).toEqual([
        "Document",
      ]);
    }
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("accumulates successive short batches at actual offsets and restores the same complete SQL catalog", async () => {
    const f = await fixture();
    let run = await f.start();
    const request = transport([2, 1, 2], 5);
    const resource = libraryPageLocalResource(request, {
      sourceId,
      locale: "en-US",
      limit: 50,
    });
    for (const [index, next] of [2, 3, 5].entries()) {
      expect(
        await synchronizeLibraryPage(run.context, request, {
          sourceId,
          locale: "en-US",
        }),
      ).toBe(index < 2);
      expect(await run.context.checkpoint(checkpointId)).toMatchObject({
        cursor: { offset: next, total: 5 },
        coverage: index < 2 ? "partial" : "complete",
      });
      const local = await resource.read(run.context);
      expect(local.data?.source?.items.map((row) => row.item_db_id)).toEqual(
        Array.from({ length: next }, (_, n) => n + 1),
      );
      expect(local.data?.hasMoreRemote).toBe(index < 2);
      expect(local.complete).toBe(index === 2);
      if (index === 0) {
        run.runtime.dispose();
        run = await f.start();
      }
    }
    expect(
      request.mock.calls.map(([path]) =>
        Number(
          new URL(path, "https://library-continuation.test").searchParams.get(
            "items_offset",
          ),
        ),
      ),
    ).toEqual([0, 2, 3]);
    expect(
      request.mock.calls.every(
        ([, init]) => init.signal instanceof AbortSignal,
      ),
    ).toBe(true);
    run.runtime.dispose();
    run = await f.start();
    request.mockRejectedValue(new TypeError("offline"));
    expect(await resource.read(run.context)).toMatchObject({
      complete: true,
      data: { hasMoreRemote: false, source: { item_count: 5 } },
    });
    expect(request).toHaveBeenCalledTimes(3);
  });

  it.each([false, true])(
    "verifies an omitted item before withdrawal (still a member: %s)",
    async (retained) => {
      const f = await fixture(),
        run = await f.start();
      const options = { sourceId, locale: "en-US" };
      await synchronizeLibraryPage(run.context, transport([4], 4), options);
      const total = retained ? 5 : 3;
      const batches = [
        [item(0), item(2)],
        retained ? [item(1), item(3), item(4)] : [item(3)],
      ];
      const request = vi.fn(async (path: string) => {
        const query = new URL(path, "https://library-continuation.test")
          .searchParams;
        const offset = Number(query.get("items_offset"));
        const exact = query.has("item_id");
        if (exact) {
          expect(query.get("item_id")).toBe(item(1).item_id);
          expect(query.has("collection_key")).toBe(false);
        }
        const items = exact ? (retained ? [item(1)] : []) : batches.shift()!;
        return Response.json({
          sources: [
            {
              source_db_id: 1,
              source_id: sourceId,
              source_type: "reading",
              title: "Reading",
              items,
              item_count: exact ? items.length : total,
              items_offset: offset,
              items_limit: exact ? 1 : 50,
              has_more_items: !exact && offset + items.length < total,
            },
          ],
        });
      });
      const resource = libraryPageLocalResource(request, {
        ...options,
        limit: 50,
      });
      await synchronizeLibraryPage(run.context, request, {
        ...options,
        head: true,
      });
      expect(
        (await resource.read(run.context)).data?.source?.items
          .map((row) => row.item_db_id)
          .sort(),
      ).toEqual(retained ? [1, 2, 3, 4] : [1, 3, 4]);
      expect((await resource.read(run.context)).data?.hasMoreRemote).toBe(true);
      await synchronizeLibraryPage(run.context, request, options);
      expect(
        (await resource.read(run.context)).data?.source?.items.map(
          (row) => row.item_db_id,
        ),
      ).toEqual(retained ? [1, 3, 2, 4, 5] : [1, 3, 4]);
      expect((await resource.read(run.context)).complete).toBe(true);
      // Membership withdrawal is not deletion of retained content/learning data.
      expect(
        (
          await run.context.query({
            collection: "library-items",
            ids: ["2"],
            limit: 1,
          })
        ).records,
      ).toHaveLength(1);
    },
  );

  it("does not attest a partial catalog complete after an empty continuation", async () => {
    const f = await fixture(),
      run = await f.start();
    const request = transport([2, 0, 3], 5);
    const options = { sourceId, locale: "en-US" };
    expect(await synchronizeLibraryPage(run.context, request, options)).toBe(
      true,
    );
    expect(await synchronizeLibraryPage(run.context, request, options)).toBe(
      false,
    );
    expect(await run.context.checkpoint(checkpointId)).toMatchObject({
      coverage: "partial",
      cursor: { offset: 2, total: 5 },
    });
    const local = await libraryPageLocalResource(request, {
      ...options,
      limit: 50,
    }).read(run.context);
    expect(local).toMatchObject({
      complete: false,
      data: { hasMoreRemote: true, source: { has_more_items: true } },
    });
    expect(await synchronizeLibraryPage(run.context, request, options)).toBe(
      false,
    );
    expect(await run.context.checkpoint(checkpointId)).toMatchObject({
      coverage: "complete",
      cursor: { offset: 5, total: 5 },
    });
    expect(
      request.mock.calls.map(([path]) =>
        Number(
          new URL(path, "https://library-continuation.test").searchParams.get(
            "items_offset",
          ),
        ),
      ),
    ).toEqual([0, 2, 2]);
  });
});

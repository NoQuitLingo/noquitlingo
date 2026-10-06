import { afterEach, describe, expect, it, vi } from "vitest";
import { createCacheScope } from "../../clientCache/identity";
import { LocalDataRuntime } from "../runtime";
import { createLocalSqliteFixture } from "../testing/sqliteFixture";
import { libraryPageLocalResource, synchronizeLibraryPage } from "./library";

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

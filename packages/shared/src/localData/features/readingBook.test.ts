import { expect, it, vi } from "vitest";
import { createCacheScope } from "../../clientCache/identity";
import { LocalDataRuntime } from "../runtime";
import { createLocalSqliteFixture } from "../testing/sqliteFixture";
import { projectedRecord } from "../records";
import { readingBookLocalResource } from "./readingBook";
import { synchronizeLibraryPage } from "./library";
import { resolveLocalSourceOpenTarget } from "./openTargets";
import * as localRuntime from "../runtime";

const savedBook = {
  item_db_id: 447,
  item_id: "local-book-original",
  title: "Already loaded in Library",
  item_type: "book",
  mode_capabilities: { reading: "native" },
  content_revision: "v21",
  cover_url: "/api/content/cover/447?v=v21",
  open_targets: {
    reading: {
      path: "/reading",
      query: { book_id: "local-cache/original.epub" },
      canonical_source_id: "local-book-original",
      document_revision: "v21",
    },
  },
};

it("resolves a reader alias to the canonical Library book, retains it across restart, and respects removal", async () => {
  const sql = await createLocalSqliteFixture();
  const scope = createCacheScope("https://reading-book.test", "reader");
  const start = () => {
    const r = new LocalDataRuntime(async () => sql.storage);
    r.setAvailable(false);
    r.setScope(scope);
    return r;
  };
  let runtime = start();
  const book = {
    item_db_id: 41,
    item_id: "local-book-canonical",
    title: "Actual Book Title",
    item_type: "epub",
    mode_capabilities: { reading: "native" },
    cover: {
      thumbnail_url: "/api/covers/book?v=1",
      image_url: null,
      version: "1",
    },
  };
  const request = vi.fn(async (path: string) => {
    const query = new URL(path, "https://reading-book.test").searchParams;
    expect(query.get("item_id")).toBe("book.epub");
    expect(query.get("items_limit")).toBe("1");
    return Response.json({
      sources: [
        {
          source_db_id: 1,
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Books",
          items: [book],
        },
      ],
    });
  });
  const resource = readingBookLocalResource(request, "book.epub");
  try {
    const context = await runtime.context();
    expect(await resource.read(context)).toEqual({ complete: false });
    await resource.synchronize(context);
    runtime.dispose();
    runtime = start();
    request.mockRejectedValue(new TypeError("offline"));
    const next = await runtime.context();
    expect((await resource.read(next)).data).toMatchObject(book);
    expect(request).toHaveBeenCalledTimes(1);
    await next.commit({
      origin: "remote",
      upserts: [
        projectedRecord("library-memberships", "removed:41", { removed: true }),
      ],
    });
    expect(await resource.read(next)).toEqual({ data: null, complete: true });
  } finally {
    runtime.dispose();
    sql.close();
  }
});

it("uses Library's retained filename identity after restart without a finale lookup", async () => {
  const sql = await createLocalSqliteFixture();
  const scope = createCacheScope("https://reading-book.test", "reader");
  const start = () => {
    const runtime = new LocalDataRuntime(async () => sql.storage);
    runtime.setAvailable(false);
    runtime.setScope(scope);
    return runtime;
  };
  let runtime = start();
  const request = vi.fn(async () =>
    Response.json({
      sources: [
        {
          source_db_id: 1,
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Books",
          items: [savedBook],
          item_count: 1,
        },
      ],
    }),
  );
  const resource = readingBookLocalResource(
    request,
    "indexed-alias",
    "local-cache/original.epub",
  );
  try {
    const context = await runtime.context();
    // An old server's failed alias lookup must not hide a known Library identity.
    await context.commit({
      origin: "remote",
      upserts: [
        projectedRecord("open-targets", "reading:book-item:indexed-alias", {
          itemDbId: null,
          canonicalItemId: null,
        }),
      ],
    });
    await synchronizeLibraryPage(context, request, {
      sourceId: "builtin:reading:local",
      locale: "en",
    });
    runtime.dispose();
    runtime = start();
    request.mockRejectedValue(new TypeError("offline"));
    const reopened = await runtime.context();
    expect(await resource.read(reopened)).toMatchObject({
      complete: true,
      data: savedBook,
    });
    await resource.synchronize(reopened);
    expect(request).toHaveBeenCalledTimes(1);
    await reopened.commit({
      origin: "remote",
      upserts: [
        projectedRecord("library-memberships", "removed:447", {
          removed: true,
        }),
      ],
    });
    expect(await resource.read(reopened)).toEqual({
      data: null,
      complete: true,
    });
  } finally {
    runtime.dispose();
    sql.close();
  }
});

it("retains the identity when opening an existing Library row without refetching", async () => {
  const sql = await createLocalSqliteFixture();
  const runtime = new LocalDataRuntime(async () => sql.storage);
  runtime.setAvailable(false);
  runtime.setScope(createCacheScope("https://reading-book.test", "reader"));
  const getRuntime = vi
    .spyOn(localRuntime, "getLocalDataRuntime")
    .mockReturnValue(runtime);
  const online = vi.fn(async () => {
    throw new TypeError("offline");
  });
  try {
    const context = await runtime.context();
    await context.commit({
      origin: "remote",
      upserts: [projectedRecord("library-items", "447", savedBook)],
    });
    const resource = readingBookLocalResource(
      online,
      "indexed-alias",
      "local-cache/original.epub",
    );
    expect(await resource.read(context)).toEqual({ complete: false });
    expect(await resolveLocalSourceOpenTarget(447, "reading", online)).toEqual(
      savedBook.open_targets.reading,
    );
    expect(await resource.read(context)).toMatchObject({
      data: savedBook,
      complete: true,
    });
    await resource.synchronize(context);
    expect(online).not.toHaveBeenCalled();
  } finally {
    getRuntime.mockRestore();
    runtime.dispose();
    sql.close();
  }
});

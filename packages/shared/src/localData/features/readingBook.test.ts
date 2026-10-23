import { expect, it, vi } from "vitest";
import { createCacheScope } from "../../clientCache/identity";
import { LocalDataRuntime } from "../runtime";
import { createLocalSqliteFixture } from "../testing/sqliteFixture";
import { projectedRecord } from "../records";
import { readingBookLocalResource } from "./readingBook";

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

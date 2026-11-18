import { describe, expect, it, vi } from "vitest";
import { createCacheKey } from "../identity";
import { ClientReadCache } from "../clientReadCache";
import { createMemoryCacheStorage } from "../memoryStorage";
import {
  sourceLibraryDirectoryResource,
  sourceLibraryPageResource,
  sourceLibraryStateResource,
} from "./sourceLibrary";

const item = {
  item_db_id: 1,
  item_id: "book",
  title: "Book",
  item_type: "epub",
  mode_capabilities: { reading: "native", sentence_study: "derivable" },
  cover: {
    thumbnail_url:
      "/api/content/asset?source_id=epub%3Abook&path=thumb.png&document_revision=rev1",
    version: "rev1",
  },
  index_status: "indexed",
  indexed_units: 10,
  resources: { signed: "https://cdn.test/private?token=secret" },
  index_error: "provider failure: /private/files/book",
  progress_percent: 70,
};
const source = {
  source_db_id: 1,
  source_id: "builtin:reading:local",
  source_type: "reading",
  title: "Reading",
  items: [item],
  item_count: 8,
  items_offset: 0,
  items_limit: 1,
  has_more_items: true,
  classification_status: { status: "running", last_error: "secret" },
  library_collections: [{ title: "not part of this page" }],
};
const options = {
  sourceId: source.source_id,
  pageSize: 1,
  offset: 0,
  index: 0,
  locale: "en-US",
};
const request = (value: unknown) =>
  vi.fn(async (_url: string, _init?: RequestInit) => Response.json(value));
const context = { signal: new AbortController().signal, validators: {} };

describe("source shelf page projection", () => {
  it("separates the collection directory from book pages, raw provider state and private URLs", async () => {
    const directory = sourceLibraryDirectoryResource(
      request({
        sources: [
          {
            ...source,
            classification_status: {
              status: "awaiting_manual",
              pending_item_count: 3,
              last_error: "secret",
            },
            library_collections: [
              {
                collection_db_id: 7,
                collection_key: "manual:books",
                title: "Books",
                item_count: 2,
                origin: "manual",
                pinned_home: true,
                home_sort_order: 1,
                match_rules: {
                  folder_keys: ["books"],
                  item_ids: ["book"],
                  provider_secret: "secret",
                },
                raw_error: "secret",
              },
            ],
          },
          { ...source, source_id: "not-built-in" },
        ],
      }),
      "en-US",
    );
    const result = await directory.fetch(context);
    if (result.status !== "modified") throw new Error("Expected data");
    expect(directory.validate(result.data)).toBe(true);
    expect(result.data.sources).toHaveLength(1);
    expect(result.data.sources[0]).toMatchObject({
      items: [],
      items_limit: 0,
      library_collections: [
        {
          title: "Books",
          match_rules: { folder_keys: ["books"], item_ids: ["book"] },
        },
      ],
    });
    expect(JSON.stringify(result.data)).not.toMatch(
      /classification_status|pending_item_count|secret|index_error/,
    );
    expect(directory.validate({ ...result.data, jobs: [] })).toBe(false);
    expect(createCacheKey(directory)).not.toBe(
      createCacheKey(
        sourceLibraryDirectoryResource(request({ sources: [] }), "zh-CN"),
      ),
    );
  });

  it("keeps only a bounded display hint for manual classification, never restoring a provider job", async () => {
    const transport = request({
      sources: [
        {
          ...source,
          classification_status: {
            status: "awaiting_manual",
            pending_item_count: 3,
            model: "provider",
            last_error: "secret",
          },
        },
      ],
    });
    const state = sourceLibraryStateResource(transport);
    expect(state.domain).toBe("user-state-preview");
    const result = await state.fetch(context);
    if (result.status !== "modified") throw new Error("Expected data");
    expect(state.validate(result.data)).toBe(true);
    expect(result.data).toEqual({
      sources: [
        {
          source_id: source.source_id,
          classification_status: {
            status: "awaiting_manual",
            pending_item_count: 3,
          },
        },
      ],
    });
    for (const status of ["running", "queued", "failed"]) {
      await expect(
        sourceLibraryStateResource(
          request({
            sources: [
              {
                ...source,
                classification_status: { status, pending_item_count: 3 },
              },
            ],
          }),
        ).fetch(context),
      ).resolves.toMatchObject({
        data: { sources: [{ classification_status: null }] },
      });
    }
    expect(transport.mock.calls[0][0]).toContain("include_collections=true");
  });

  it("stores only the shelf core while retaining exact asset revision and content availability", async () => {
    const resource = sourceLibraryPageResource(
      request({ sources: [source] }),
      options,
    );
    const result = await resource.fetch(context);
    expect(result.status).toBe("modified");
    if (result.status !== "modified") throw new Error("Expected data");
    expect(resource.validate(result.data)).toBe(true);
    expect(result.data.source?.items[0]).toMatchObject({
      item_id: "book",
      index_status: "indexed",
      cover: { version: "rev1" },
    });
    expect(JSON.stringify(result.data)).toContain("document_revision=rev1");
    expect(JSON.stringify(result.data)).not.toMatch(
      /secret|provider failure|resources|progress_percent|classification_status|library_collections/,
    );
    expect(
      resource.validate({ ...result.data, raw_error: "must not persist" }),
    ).toBe(false);
  });
  it("keeps index blocking state but never a raw index error or credentials", async () => {
    const resource = sourceLibraryPageResource(
      request({
        sources: [
          {
            ...source,
            items: [
              {
                ...item,
                index_status: "migration_blocked",
                cover_url: "https://cdn.test/image?signature=secret",
                cover: {
                  image_url: "https://cdn.test/image?access_token=secret",
                },
              },
            ],
          },
        ],
      }),
      options,
    );
    const result = await resource.fetch(context);
    if (result.status !== "modified") throw new Error("Expected data");
    expect(result.data.source?.items[0].index_status).toBe("migration_blocked");
    expect(JSON.stringify(result.data)).not.toMatch(/secret|index_error/);
  });
  it("retains only a fixed DRM marker for the existing blocked-file UX", async () => {
    const resource = sourceLibraryPageResource(
      request({
        sources: [
          {
            ...source,
            items: [
              {
                ...item,
                index_status: "failed",
                index_error:
                  "ebook-convert /private/book DRMError: provider secret",
              },
            ],
          },
        ],
      }),
      options,
    );
    const result = await resource.fetch(context);
    if (result.status !== "modified") throw new Error("Expected data");
    expect(result.data.source?.items[0].index_error).toBe("drm");
    expect(resource.validate(result.data)).toBe(true);
    expect(JSON.stringify(result.data)).not.toMatch(
      /provider secret|private\/book/,
    );
  });
  it("captures filters, page size and locale in the family, excluding offset from the family identity", async () => {
    const transport = request({ sources: [{ ...source, items_offset: 1 }] });
    const resource = sourceLibraryPageResource(transport, {
      ...options,
      offset: 1,
      index: 1,
      revision: 7,
      collectionKey: "collection:a",
      searchQuery: "Book & one",
    });
    await resource.fetch(context);
    const url = new URL(
      transport.mock.calls[0][0] as string,
      "https://backend.test",
    );
    expect(url.pathname).toBe("/api/content/local-source-library");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      source_id: source.source_id,
      items_limit: "1",
      items_offset: "1",
      include_collections: "true",
      collection_key: "collection:a",
      search_query: "Book & one",
    });
    expect(resource.page).toEqual({ index: 1, revision: 7 });
    expect(createCacheKey({ ...resource, page: { index: 0 } })).not.toContain(
      '"offset"',
    );
    const first = sourceLibraryPageResource(transport, options);
    expect(createCacheKey(first)).not.toBe(
      createCacheKey(
        sourceLibraryPageResource(transport, { ...options, locale: "zh-CN" }),
      ),
    );
  });
  it("rejects mismatched offsets, oversized pages and invalid capabilities", async () => {
    for (const value of [
      { ...source, items_offset: 10 },
      { ...source, items: [item, item] },
      {
        ...source,
        items: [{ ...item, mode_capabilities: { reading: "guess" } }],
      },
      {
        ...source,
        items: [{ ...item, index_status: "raw message /private/path" }],
      },
    ]) {
      await expect(
        sourceLibraryPageResource(request({ sources: [value] }), options).fetch(
          context,
        ),
      ).rejects.toMatchObject({ code: "invalid-response" });
    }
  });
  it("treats a missing requested source as an empty shelf, not another source's data", async () => {
    const resource = sourceLibraryPageResource(
      request({ sources: [{ ...source, source_id: "foreign" }] }),
      options,
    );
    await expect(resource.fetch(context)).resolves.toMatchObject({
      data: { offset: 0, source: null },
    });
  });
  it("distinguishes exact continuation offsets within the first nominal page without admitting a false head", async () => {
    const transport = request({ sources: [{ ...source, items_offset: 2 }] });
    const head = sourceLibraryPageResource(transport, {
      ...options,
      pageSize: 50,
    });
    const partial = sourceLibraryPageResource(transport, {
      ...options,
      pageSize: 50,
      offset: 2,
    });
    const next = sourceLibraryPageResource(transport, {
      ...options,
      pageSize: 50,
      offset: 3,
    });
    expect(new Set([head, partial, next].map(createCacheKey)).size).toBe(3);
    expect(head.page?.index).toBe(0);
    expect(partial.page?.index).toBe(1);
    expect(next.page?.index).toBe(1);
    const result = await partial.fetch(context);
    expect(result).toMatchObject({ data: { offset: 2 } });
    if (result.status !== "modified") throw new Error("Expected data");
    expect(partial.validate(result.data)).toBe(true);
    expect(next.validate(result.data)).toBe(false);
    expect(() =>
      sourceLibraryPageResource(transport, {
        ...options,
        pageSize: 50,
        offset: 50,
        index: 0,
      }),
    ).toThrow();
  });

  it("bounds page input before transport", () => {
    const transport = request({ sources: [] });
    for (const invalid of [
      { pageSize: 0 },
      { pageSize: 101 },
      { offset: -1 },
      { index: 0, offset: 1 },
    ]) {
      expect(() =>
        sourceLibraryPageResource(transport, { ...options, ...invalid }),
      ).toThrow();
    }
    expect(transport).not.toHaveBeenCalled();
  });
  it("actually restores the first three pages, while fourth-page reads remain online", async () => {
    const transport = vi.fn(async (url: string) => {
      const offset = Number(
        new URL(url, "https://backend.test").searchParams.get("items_offset"),
      );
      return Response.json({
        sources: [
          {
            ...source,
            items_offset: offset,
            items: [
              { ...item, item_db_id: offset + 1, item_id: `book-${offset}` },
            ],
          },
        ],
      });
    });
    const storage = createMemoryCacheStorage();
    const cache = new ClientReadCache(storage);
    cache.setScope("alice");
    const head = await cache.read(
      sourceLibraryPageResource(transport, options),
    );
    for (let index = 1; index < 4; index++)
      await cache.read(
        sourceLibraryPageResource(transport, {
          ...options,
          offset: index,
          index,
          revision: head.pageRevision,
        }),
      );
    expect(transport).toHaveBeenCalledTimes(4);
    for (let index = 0; index < 4; index++)
      await cache.read(
        sourceLibraryPageResource(transport, {
          ...options,
          offset: index,
          index,
          ...(index ? { revision: head.pageRevision } : {}),
        }),
      );
    expect(transport).toHaveBeenCalledTimes(5);
    expect(await cache.usage()).toMatchObject({ entries: 3 });
    cache.dispose();
  });
});

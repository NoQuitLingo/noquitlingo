import { describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientReadCache";
import { createMemoryCacheStorage } from "../memoryStorage";
import { CLIENT_CACHE_LIMITS } from "../policies";
import {
  audiobookLibraryResource,
  comicLibraryResource,
  comicLibraryStateResource,
  epubStudyCatalogResource,
} from "./libraryCatalog";

const book = {
  id: "book",
  title: "Book",
  author: "Author",
  publisher: null,
  description: null,
  language: null,
  cover_image_url: null,
  has_subtitles: true,
  transcript_status: "ready",
  track_count: 3,
  canonical_id: null,
  managed: false,
  subscribed: false,
  provenance_label: null,
  feed_id: null,
  source_kind: "operator",
};
const audiobookEnvelope = (items: unknown[]) => ({
  items,
  total: items.length,
  limit: 200,
  offset: 0,
});
const comic = {
  id: "comic-one",
  source_id: "comic:comic-one:0",
  title: "Comic",
  format: "cbz",
  page_count: 10,
  thumbnail_url:
    "/api/content/asset?source_id=comic%3Acomic-one%3A0&path=cover-thumb&v=revision",
  metadata: { error: "/private/provider-secret" },
  progress: {
    source_type: "comic",
    source_id: "comic:comic-one:0",
    anchor: { kind: "page", index: 4 },
    is_completed: false,
    updated_at: "2026-09-08T10:00:00Z",
    completed_at: null,
  },
  card_state: "continue",
  provider_job: { status: "processing" },
};
const context = { signal: new AbortController().signal, validators: {} };
const response = (value: unknown) => vi.fn(async () => Response.json(value));

describe("dedicated library cache resources", () => {
  it("projects only EPUB selector fields and rejects unidentifiable books", async () => {
    const item = {
      id: "book",
      title: "Book",
      size_bytes: 42,
      filename: "book.epub",
      source_format: "epub",
      index_status: "migration_blocked",
      article_count: 3,
    };
    const resource = epubStudyCatalogResource(
      response({
        items: [
          {
            ...item,
            provider_path: "/private",
            index_error: "/private/converter-error",
            epub_parse_report: { path: "/private/report" },
            progress: 5,
          },
        ],
      }),
    );
    const result = await resource.fetch(context);
    expect(result).toMatchObject({ data: { items: [item] } });
    expect(resource.validate({ items: [item] })).toBe(true);
    expect(resource.validate({ items: [{ ...item, progress: 5 }] })).toBe(
      false,
    );
    await expect(
      epubStudyCatalogResource(
        response({ items: [{ title: "Missing ID" }] }),
      ).fetch(context),
    ).rejects.toMatchObject({ code: "invalid-response" });
    await expect(
      epubStudyCatalogResource(
        response({ items: [{ ...item, article_count: -1 }] }),
      ).fetch(context),
    ).rejects.toMatchObject({ code: "invalid-response" });
  });
  it("preserves audiobook card semantics without persisting progress or media credentials", async () => {
    const resource = audiobookLibraryResource(
      response(
        audiobookEnvelope([
          {
            ...book,
            audio_url: "https://cdn.test/?token=secret",
            progress: 42,
          },
        ]),
      ),
      "en-US",
    );
    const result = await resource.fetch(context);
    expect(result).toMatchObject({ data: audiobookEnvelope([book]) });
    if (result.status !== "modified") throw new Error("Expected data");
    expect(resource.validate(result.data)).toBe(true);
    expect(
      resource.validate(audiobookEnvelope([{ ...book, progress: 42 }])),
    ).toBe(false);
  });
  it("splits comic progress from core and preserves only safe availability codes", async () => {
    const request = response({ items: [comic] });
    const core = comicLibraryResource(request, "en-US");
    const state = comicLibraryStateResource(request, "en-US");
    const [coreResult, stateResult] = await Promise.all([
      core.fetch(context),
      state.fetch(context),
    ]);
    expect(core.domain).toBe("navigation");
    expect(state.domain).toBe("user-state-preview");
    if (coreResult.status !== "modified" || stateResult.status !== "modified")
      throw new Error("Expected data");
    expect(core.validate(coreResult.data)).toBe(true);
    expect(state.validate(stateResult.data)).toBe(true);
    expect(coreResult.data.items[0]).toMatchObject({
      metadata: { problem_label: "unreadable" },
    });
    expect(JSON.stringify(coreResult.data)).not.toMatch(
      /progress|private|provider|card_state/,
    );
    expect(stateResult.data.items[0].progress?.anchor).toEqual({
      kind: "page",
      index: 4,
    });
    expect(JSON.stringify(stateResult.data)).not.toMatch(
      /thumbnail|metadata|provider/,
    );
    const signed = await comicLibraryResource(
      response({
        items: [
          { ...comic, thumbnail_url: "https://cdn.test/?signature=secret" },
        ],
      }),
      "en-US",
    ).fetch(context);
    expect(JSON.stringify(signed)).not.toContain("secret");
  });
  it("rejects mismatched comic/progress identities instead of associating another book", async () => {
    for (const item of [
      { ...comic, source_id: "comic:other:0" },
      { ...comic, progress: { ...comic.progress, source_id: "comic:other:0" } },
    ]) {
      await expect(
        comicLibraryStateResource(response({ items: [item] }), "en-US").fetch(
          context,
        ),
      ).rejects.toMatchObject({ code: "invalid-response" });
    }
  });
  it("restores qualified core from disk while its separate progress preview expires", async () => {
    let now = Date.now();
    const storage = createMemoryCacheStorage();
    const request = response({ items: [comic] });
    const cache = new ClientReadCache(storage, { now: () => now });
    cache.setScope("https://backend.test|alice");
    await cache.read(comicLibraryResource(request, "en-US"));
    await cache.read(comicLibraryStateResource(request, "en-US"));
    cache.dispose();
    now += CLIENT_CACHE_LIMITS.domains["user-state-preview"].displayMs + 1;
    request.mockRejectedValue(new Error("offline"));
    const reopened = new ClientReadCache(storage, { now: () => now });
    reopened.setScope("https://backend.test|alice");
    expect(
      await reopened.read(comicLibraryResource(request, "en-US")),
    ).toMatchObject({
      data: { items: [{ title: "Comic" }] },
      refreshFailed: true,
    });
    await expect(
      reopened.read(comicLibraryStateResource(request, "en-US")),
    ).rejects.toMatchObject({ code: "unavailable" });
    reopened.setScope("https://other.test|alice");
    await expect(
      reopened.read(comicLibraryResource(request, "en-US")),
    ).rejects.toMatchObject({ code: "unavailable" });
    reopened.dispose();
  });
  it.each([401, 403, 404])(
    "withdraws the old audiobook core on confirmed HTTP %s",
    async (status) => {
      const request = response(audiobookEnvelope([book]));
      const cache = new ClientReadCache(createMemoryCacheStorage());
      cache.setScope("alice");
      const resource = audiobookLibraryResource(request, "en-US");
      await cache.read(resource);
      request.mockResolvedValue(new Response(null, { status }));
      await expect(cache.read(resource, { force: true })).rejects.toBeDefined();
      request.mockRejectedValue(new Error("offline"));
      await expect(cache.read(resource)).rejects.toBeDefined();
      cache.dispose();
    },
  );
});

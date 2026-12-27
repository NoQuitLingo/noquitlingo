import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { publishApiMutation, setContinueVisibility } from "@noquitlingo/api";
import { ClientReadCache } from "../../clientCache/clientReadCache";
import { createCacheScope } from "../../clientCache/identity";
import { createMemoryCacheStorage } from "../../clientCache/memoryStorage";
import type {
  NavigationContinueItem,
  NavigationContinueResponse,
  NavigationRequest,
} from "../../clientCache/resources/navigation";
import type { ReadingCore } from "../../clientCache/resources/readingCore";
import { groupEpubContinueItems } from "../../utils/groupEpubContinueItems";
import { readingBookmarkIdentity } from "../../utils/readingBookmarkController";
import { saveReadingBookmark } from "../../utils/readingBookmarkStore";
import { createReadingProgressBinding } from "../../utils/readingProgressBinding";
import { bindLocalDataRuntime, type LocalDataRuntime } from "../runtime";
import { createLocalSqliteFixture } from "../testing/sqliteFixture";
import { localInputDigest } from "../identity";
import { projectedRecord, readRecord, recordObject } from "../records";
import {
  navigationContinueLocalResource,
  registerNavigationPreparation,
} from "./navigation";
import { rememberActiveReading } from "./reading";
import { readingDirectoryMembership } from "./readingDirectoryRefresh";
import {
  hideContinueBook,
  hideContinueItem,
  reopenContinueBook,
} from "./continueVisibility";
import { registerLibraryPreparation, synchronizeLibraryPage } from "./library";

vi.mock("@noquitlingo/api", async (original) => ({
  ...(await original<typeof import("@noquitlingo/api")>()),
  setContinueVisibility: vi.fn(),
}));

const scope = createCacheScope("https://navigation.test", "reader");
const revision = "a".repeat(64);
const book: NavigationContinueItem = {
  id: "epub:book@u8:5:reading",
  source_type: "epub",
  content_id: "book",
  source_id: "epub:book@u8:5",
  mode: "reading",
  title: "Dinosaurs",
  chapter_title: "Flesh-eaters",
  subtitle: "Continue in Reading - Chapter 6: Flesh-eaters",
  cover_image_url: `/api/content/delivery/cover/42/cover-thumb?v=${revision}`,
  progress_percent: 30,
  updated_at: "2026-10-09T05:17:31Z",
  path: "/reading?source_id=epub%3Abook%40u8%3A5",
  source_collection_id: "reading",
  source_card_id: "epub:book",
};
const study: NavigationContinueItem = {
  ...book,
  id: "epub:book@u8:5:sentence_study",
  mode: "sentence_study",
  progress_percent: 20,
  updated_at: "2026-10-07T05:17:31Z",
  path: "/sentence-study?source_id=epub%3Abook%40u8%3A5",
};
const podcast: NavigationContinueItem = {
  id: "podcast:1",
  source_type: "podcast",
  content_id: "1",
  mode: "podcast_normal",
  title: "Episode",
  path: "/podcast/feed/1",
  updated_at: "2026-10-08T05:17:31Z",
};
const core: ReadingCore = {
  requested_source_id: book.source_id!,
  id: book.source_id!,
  source_type: "epub",
  core_revision: revision,
  title: book.chapter_title!,
  full_text: "One.",
  sentence_count: 100,
  blocks: [],
  metadata: { artifact_key: revision },
};
let database: Awaited<ReturnType<typeof createLocalSqliteFixture>>;
let cache: ClientReadCache;
let runtime: LocalDataRuntime;
let unregister: (() => void) | undefined;
let remote: NavigationContinueResponse;
let request: ReturnType<typeof vi.fn<NavigationRequest>>;
const bookmarkRows = new Map<string, string>();
const bookmarkStorage = {
  getItem: async (key: string) => bookmarkRows.get(key) ?? null,
  setItem: async (key: string, value: string) => {
    bookmarkRows.set(key, value);
  },
  removeItem: async (key: string) => {
    bookmarkRows.delete(key);
  },
};
async function startOwner() {
  unregister?.();
  runtime?.dispose();
  cache?.dispose();
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(scope);
  runtime = bindLocalDataRuntime(cache, async () => database.storage);
  // Explicit reads drive this fixture; no ambient preparation or requests.
  runtime.setAvailable(false);
  await runtime.context();
  unregister = registerNavigationPreparation(runtime, request, bookmarkStorage);
}
const resource = () =>
  navigationContinueLocalResource(runtime, request, { locale: "en-US" });
async function synchronize() {
  await resource().synchronize({
    ...(await runtime.context()),
    refreshRequested: true,
  });
}
async function readItems() {
  return (await resource().read(await runtime.context())).data!.items;
}
async function readBookLocally(filename?: string) {
  await rememberActiveReading(
    { ...core, metadata: { ...core.metadata, filename } },
    scope,
  );
  await saveReadingBookmark(
    {
      storage: bookmarkStorage,
      binding: createReadingProgressBinding(
        scope,
        () => runtime.getAdmission()?.scope === scope,
      ),
      identity: readingBookmarkIdentity(core),
      signal: (await runtime.context()).signal,
    },
    { kind: "sentence", index: 62 },
  );
}
beforeEach(async () => {
  database = await createLocalSqliteFixture();
  vi.mocked(setContinueVisibility).mockReset();
  bookmarkRows.clear();
  remote = { items: [book, podcast, study] };
  request = vi.fn(async () => Response.json(remote));
  await startOwner();
});
afterEach(() => {
  unregister?.();
  unregister = undefined;
  runtime.dispose();
  cache.dispose();
  database.close();
  vi.restoreAllMocks();
});

describe("Continue local Reading projection", () => {
  it("persists preparation hints for relevant accepted changes without invalidating preparation on timing uploads", async () => {
    const context = await runtime.context();
    publishApiMutation(scope, "POST", "/api/content/activity");
    await vi.waitFor(async () => {
      expect(
        await context.checkpoint("statistics:refresh-request"),
      ).not.toBeNull();
    });
    for (const feature of ["reading", "learning", "podcast"])
      expect(
        await context.checkpoint(`preparation:refresh:${feature}`),
      ).toBeNull();
    const parent = JSON.stringify(["canonical-book", revision]);
    await context.commit({
      origin: "remote",
      upserts: [
        projectedRecord("library-items", "42", {
          source_format: "epub",
          open_targets: {
            reading: {
              query: { book_id: "book.epub" },
              document_revision: revision,
            },
          },
        }),
        readingDirectoryMembership(
          "book.epub",
          parent,
          revision,
          book.source_id!,
          "42",
        ),
        projectedRecord(
          "open-targets",
          "reading:book:book.epub",
          { parent },
          { revision },
        ),
        projectedRecord(
          "library-units",
          `${parent}:${book.source_id}`,
          { progress_total: 100 },
          { parent, revision },
        ),
      ],
    });
    publishApiMutation(
      scope,
      "PUT",
      "/api/content/progress",
      {
        sourceType: "epub",
        sourceId: book.source_id!,
        documentRevision: revision,
      },
      {
        source_type: "epub",
        source_id: book.source_id!,
        document_revision: revision,
        anchor: { kind: "sentence", index: 3 },
        updated_at: "2026-11-01T10:00:00Z",
      },
    );
    await vi.waitFor(async () => {
      expect(
        await context.checkpoint(
          `preparation:refresh:learning:${localInputDigest(book.source_id!)}`,
        ),
      ).not.toBeNull();
      expect(
        await context.checkpoint(
          `preparation:refresh:reading:${localInputDigest("reading:book:book.epub")}`,
        ),
      ).toBeNull();
      expect(
        recordObject(
          await readRecord(
            context,
            "library-units",
            `${parent}:${book.source_id}`,
          ),
        )?.content_progress,
      ).toMatchObject({
        anchor: { kind: "sentence", index: 3 },
        current_index: 4,
        total: 100,
      });
    });
    for (const feature of ["reading", "learning"])
      expect(
        await context.checkpoint(`preparation:refresh:${feature}`),
      ).toBeNull();
    publishApiMutation(scope, "POST", "/api/podcast/subscribe");
    await vi.waitFor(async () => {
      expect(
        await context.checkpoint("preparation:refresh:podcast"),
      ).not.toBeNull();
    });
  });

  it("updates the retained Continue card after accepted audiobook progress", async () => {
    const audiobook: NavigationContinueItem = {
      id: "audiobook:audio",
      source_type: "audiobook",
      content_id: "audio",
      mode: "audiobook_casual",
      title: "An audiobook",
      path: "/audiobook/audio",
      progress_percent: 10,
    };
    remote = { items: [audiobook] };
    request.mockImplementation(async (path) =>
      Response.json(
        path.startsWith("/api/content/continue?")
          ? remote
          : {
              schema_version: "1",
              collections: Object.fromEntries(
                ["reading", "podcast", "audiobook", "visual-reading"].map(
                  (name) => [name, { count: 0, previews: [] }],
                ),
              ),
            },
      ),
    );
    await synchronize();
    runtime.setAvailable(true);
    const updated = { ...audiobook, progress_percent: 25 };
    remote = { items: [updated] };
    publishApiMutation(scope, "PUT", "/api/content/audiobook/audio/progress");
    const context = await runtime.context();
    await vi.waitFor(async () => {
      expect(await readItems()).toEqual([updated]);
      expect(
        await context.checkpoint("statistics:refresh-request"),
      ).not.toBeNull();
    });
  });

  it("keeps the book card and its recent position after Reading, refresh and restart", async () => {
    await synchronize();
    expect(await readItems()).toEqual(remote.items);
    await readBookLocally();
    const expected = { ...book, progress_percent: 63 };
    const assertCard = async () => {
      const items = await readItems();
      expect(items).toEqual([expected, podcast, study]);
      expect(groupEpubContinueItems(items, items)[0]).toEqual(expected);
    };
    await assertCard();
    await synchronize();
    await assertCard();
    await startOwner();
    request.mockClear();
    await assertCard();
    expect(request).not.toHaveBeenCalled();
  });

  it("keeps a local-only Reading entry without replacing Sentence Study for the same chapter", async () => {
    remote = { items: [podcast, study] };
    await synchronize();
    await readBookLocally();
    const items = await readItems();
    expect(items).toEqual([
      {
        id: `reading:${core.id}`,
        source_type: "epub",
        content_id: core.id,
        source_card_id: "epub:book",
        source_id: core.id,
        mode: "reading",
        title: core.title,
        chapter_title: core.title,
        path: `/reading?source_id=${encodeURIComponent(core.id)}`,
        progress_percent: 63,
      },
      podcast,
      study,
    ]);
  });
});

async function replay() {
  // Drive the journal without racing the ordinary background recipes.
  vi.spyOn(runtime, "wake").mockImplementation(() => undefined);
  runtime.setAvailable(true);
  await runtime.flush();
  runtime.setAvailable(false);
}

it("dismisses only the episode offline, then accepts fresh activity at the same visibility revision", async () => {
  const episode = { ...podcast, source_id: "podcast:7" };
  remote = { items: [episode, book], visibility: { revision: 0, hidden: {} } };
  await synchronize();
  await hideContinueItem(episode);
  await startOwner();
  expect(await readItems()).toEqual([book]);

  vi.mocked(setContinueVisibility).mockImplementationOnce(
    async ({ operation_id }) => ({
      operation_id,
      book_id: "podcast:1",
      revision: 1,
      hidden_by: operation_id,
      reopened_at: null,
    }),
  );
  await replay();
  expect(setContinueVisibility).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "hide",
      source_id: "podcast:1",
      activity_at: podcast.updated_at,
    }),
    expect.anything(),
  );
  await synchronize();
  expect(await readItems()).toEqual([book]);

  const resumed = { ...episode, updated_at: "2026-10-10T05:17:31Z" };
  remote = { items: [resumed, book], visibility: { revision: 1, hidden: {} } };
  await synchronize();
  expect(await readItems()).toEqual([resumed, book]);
  await hideContinueItem(resumed);
  expect(await readItems()).toEqual([book]);
});

describe("Continue EPUB visibility", () => {
  it("hides all modes, suggestions and local chapters across restart without touching progress or other accounts", async () => {
    const next: NavigationContinueItem = {
      ...book,
      source_id: "epub:book@u41:7",
      next_chapter_handoff: {
        kind: "completed_to_next",
        completed_source_id: "epub:book@u41:6",
        completed_unit_index: 6,
        completed_subtitle: "Finished chapter 7",
      },
    };
    remote = { items: [study, next, podcast] };
    await synchronize();
    await readBookLocally();
    const saved = new Map(bookmarkRows);
    await reopenContinueBook(core.id);
    await hideContinueBook("plain_text:book:0");
    await hideContinueBook("podcast:7");
    expect(await database.storage.operations(scope, 10)).toHaveLength(0);
    await hideContinueBook("epub:book@u8:0");
    expect(await readItems()).toEqual([podcast]);
    await startOwner();
    await synchronize();
    expect(await readItems()).toEqual([podcast]);
    expect(bookmarkRows).toEqual(saved);
    expect(setContinueVisibility).not.toHaveBeenCalled();
    cache.setScope(
      createCacheScope("https://navigation.test", "another-reader"),
    );
    await synchronize();
    expect(await readItems()).toEqual(remote.items);
  });

  it("retries the same hide and reopens against that token without letting its earlier receipt erase the pending reopen", async () => {
    remote = { items: [podcast] };
    await synchronize();
    await readBookLocally();
    const saved = new Map(bookmarkRows);
    await Promise.all([
      hideContinueBook(core.id),
      reopenContinueBook("epub:book:2"),
      reopenContinueBook(core.id),
    ]);
    const [hide, reopen] = await database.storage.operations(scope, 10);
    const send = vi.mocked(setContinueVisibility);
    send.mockRejectedValueOnce(new TypeError("lost reply"));
    await replay();
    expect(send).toHaveBeenCalledTimes(1);
    await startOwner();
    remote.visibility = { revision: 1, hidden: { "epub:book": hide.id } };
    await synchronize();
    const reopenedAt = "2030-05-02T12:00:00Z";
    send.mockImplementation(async ({ operation_id, action }) => {
      if (action === "reopen")
        expect(
          (await readItems()).find((item) => item.source_id === core.id)
            ?.updated_at,
        ).toEqual(expect.any(String));
      return {
        operation_id,
        book_id: "epub:book",
        hidden_by: action === "hide" ? hide.id : null,
        reopened_at: action === "hide" ? null : reopenedAt,
        revision: action === "hide" ? 1 : 2,
      };
    });
    const refresh = vi.spyOn(runtime, "requestResourceRefresh");
    await replay();
    const input = { operation_id: hide.id, action: "hide", source_id: core.id };
    expect(send.mock.calls.map(([body]) => body)).toEqual([
      input,
      input,
      {
        operation_id: reopen.id,
        action: "reopen",
        source_id: "epub:book:2",
        hide_id: hide.id,
      },
    ]);
    expect(refresh).toHaveBeenCalledWith(
      expect.objectContaining({ id: resource().id }),
    );
    expect(await database.storage.operations(scope, 10)).toEqual([]);
    await synchronize();
    const items = await readItems();
    expect(groupEpubContinueItems(items, items)[0]).toMatchObject({
      source_id: core.id,
      updated_at: reopenedAt,
      progress_percent: 63,
    });
    expect(bookmarkRows).toEqual(saved);
  });

  it("keeps a reopened remote-only book ahead of a stale hidden list without promoting every chapter", async () => {
    remote = {
      items: [study, podcast, book],
      visibility: { revision: 0, hidden: {} },
    };
    await synchronize();
    await hideContinueBook(core.id);
    await reopenContinueBook(core.id);
    const reopenedAt = "2030-01-01T00:00:00Z";
    vi.mocked(setContinueVisibility).mockImplementation(
      async ({ operation_id, action }) => ({
        operation_id,
        book_id: "epub:book",
        revision: action === "hide" ? 1 : 2,
        hidden_by: action === "hide" ? operation_id : null,
        reopened_at: action === "hide" ? null : reopenedAt,
      }),
    );
    await replay();
    remote = {
      items: [podcast],
      visibility: { revision: 1, hidden: { "epub:book": "old-hide" } },
    };
    await synchronize();
    expect(await readItems()).toEqual([
      { ...book, updated_at: reopenedAt },
      podcast,
      study,
    ]);
  });

  it("uses the latest remote hide, preserves a concurrent different hide and accepts newer full-snapshot absence", async () => {
    await readBookLocally();
    remote = {
      items: [podcast],
      visibility: { revision: 10, hidden: { "epub:book": "new-hide" } },
    };
    await synchronize();
    remote = {
      items: [book, podcast],
      visibility: { revision: 9, hidden: {} },
    };
    await synchronize();
    await startOwner();
    expect(await readItems()).toEqual([podcast]);
    await reopenContinueBook(core.id);
    vi.mocked(setContinueVisibility).mockImplementation(
      async ({ operation_id }) => ({
        operation_id,
        book_id: "epub:book",
        revision: 11,
        hidden_by: "another-device",
        reopened_at: null,
      }),
    );
    await replay();
    expect(setContinueVisibility).toHaveBeenCalledWith(
      expect.objectContaining({ action: "reopen", hide_id: "new-hide" }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(await readItems()).toEqual([podcast]);
    remote.visibility = { revision: 12, hidden: {} };
    await synchronize();
    expect((await readItems())[0]).toMatchObject({
      source_id: core.id,
      progress_percent: 63,
    });
    await reopenContinueBook(core.id);
    expect(await database.storage.operations(scope, 10)).toEqual([]);
  });

  it("uses the retained Library cover and title when reopening offline after a synced hide", async () => {
    const filename = "local-cache/example.epub";
    await synchronizeLibraryPageForBook("canonical", filename);
    await readBookLocally(filename);
    remote = {
      items: [],
      visibility: { revision: 2, hidden: { "epub:book": "remote-hide" } },
    };
    await synchronize();
    expect(await readItems()).toEqual([]);
    await reopenContinueBook(core.id);
    expect(await readItems()).toMatchObject([
      {
        title: "Dinosaurs",
        chapter_title: "Flesh-eaters",
        cover_image_url: "/api/content/cover/42",
        progress_percent: 63,
      },
    ]);
  });

  it("backfills beyond a full page of hidden local chapters before consulting their bookmarks", async () => {
    await readBookLocally();
    await (
      await runtime.context()
    ).commit({
      origin: "remote",
      upserts: Array.from({ length: 20 }, (_, index) => {
        const sourceId = `epub:other@u8:${index}`;
        return projectedRecord(
          "open-targets",
          `reading:entry:${sourceId}`,
          {
            sourceId,
            title: "Other",
            bookmarkIdentity: readingBookmarkIdentity({
              ...core,
              id: sourceId,
            }),
          },
          { parent: "reading:entries", order: "0" },
        );
      }),
    });
    const read = vi.spyOn(bookmarkStorage, "getItem");
    await hideContinueBook("epub:other:0");
    expect(await readItems()).toMatchObject([
      { source_id: core.id, progress_percent: 63 },
    ]);
    expect(read.mock.calls.every(([key]) => !key.includes("other"))).toBe(true);
  });

  it.each([false, true])(
    "keeps removed Library entries out of local fallback until re-admission (filename alias: %s)",
    async (alias) => {
      const remove = registerLibraryPreparation(runtime, request);
      try {
        const itemId = alias ? "canonical" : "book";
        const filename = "local-cache/example.epub";
        const acquire = () => synchronizeLibraryPageForBook(itemId, filename);
        if (alias) await acquire();
        remote = { items: [podcast] };
        await synchronize();
        await readBookLocally(filename);
        publishApiMutation(
          scope,
          "DELETE",
          `/api/content/library-entries/reading/${itemId}`,
        );
        await vi.waitFor(async () =>
          expect(await readItems()).toEqual([podcast]),
        );
        await acquire();
        expect((await readItems())[0]).toMatchObject({
          source_id: core.id,
          progress_percent: 63,
        });
        expect(await database.storage.operations(scope, 10)).toEqual([]);
      } finally {
        remove();
      }
    },
  );
});

async function synchronizeLibraryPageForBook(itemId: string, filename: string) {
  const sourceId = "builtin:reading:local";
  await synchronizeLibraryPage(
    await runtime.context(),
    async () =>
      Response.json({
        sources: [
          {
            source_id: sourceId,
            source_db_id: 1,
            source_type: "reading",
            title: "Books",
            item_count: 1,
            items: [
              {
                item_db_id: 42,
                item_id: itemId,
                title: book.title,
                cover_url: "/api/content/cover/42",
                item_type: "book",
                content_revision: revision,
                mode_capabilities: { reading: "native" },
                open_targets: {
                  reading: {
                    path: "/reading",
                    query: { book_id: filename },
                    canonical_source_id: itemId,
                    document_revision: revision,
                  },
                },
              },
            ],
          },
        ],
      }),
    { sourceId, locale: "en-US" },
  );
}

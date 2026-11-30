import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { publishApiMutation } from "@lumoralingo/api";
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
async function readBookLocally() {
  await rememberActiveReading(core, scope);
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

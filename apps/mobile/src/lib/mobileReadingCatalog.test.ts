import { afterEach, expect, it, vi } from "vitest";
import {
  ClientReadCache,
  createCacheScope,
  createMemoryCacheStorage,
  epubStudyCatalogResource,
} from "@noquitlingo/shared/client-cache";
import {
  audiobookShelfLocalResource,
  comicShelfLocalResource,
  libraryDirectoryLocalResource,
  libraryPageLocalResource,
  snapshotLocalResource,
} from "@noquitlingo/shared/local-data";
import {
  createMobileLocalFixture,
  type MobileLocalFixture,
} from "../test/localDataFixture";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
let cache: ClientReadCache;
let fixture: MobileLocalFixture | undefined;
vi.mock("@noquitlingo/api", async (original) => ({
  ...(await original<typeof import("@noquitlingo/api")>()),
  authFetch: request,
}));
vi.mock("./mobileClientCache", () => ({ getMobileClientCache: () => cache }));
vi.mock("../i18n/mobileI18n", () => ({
  getResolvedMobileUiLocale: () => "en-US",
}));
import {
  getMobileReadingCatalog,
  markMobileUploadShelvesForRefresh,
} from "./mobileReadingCatalog";

afterEach(() => {
  fixture?.dispose();
  fixture = undefined;
  cache?.dispose();
  vi.resetAllMocks();
});

it.each(["transport", "503"])(
  "reopens the acquired Reading selector after %s without losing its availability hints",
  async (failure) => {
    const scope = createCacheScope("https://mobile.test", "account-a");
    cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope(scope);
    fixture = await createMobileLocalFixture(cache);
    fixture.runtime.setAvailable(true);
    const books = {
      items: [
        {
          id: "book",
          title: "Saved Book",
          size_bytes: 42,
          source_format: "epub",
          index_status: "ready",
        },
      ],
    };
    // Business records are projected by their feature owner, not an HTTP cache.
    request.mockImplementation(async () =>
      Response.json(books, {
        headers: { "Cache-Control": "private, no-store" },
      }),
    );
    await expect(getMobileReadingCatalog()).resolves.toEqual(books);
    expect(request).toHaveBeenCalledWith(
      "/api/content/catalog/epub",
      expect.any(Object),
    );

    cache.dispose();
    cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope(scope);
    await fixture.reopen(cache);
    fixture.runtime.setAvailable(true);
    if (failure === "transport")
      request.mockRejectedValue(new TypeError("offline"));
    else
      request.mockImplementation(
        async () => new Response(null, { status: 503 }),
      );
    await expect(getMobileReadingCatalog()).resolves.toEqual(books);
    const resource = snapshotLocalResource(
      "library",
      epubStudyCatalogResource(request),
    );
    await vi.waitFor(() =>
      expect(fixture!.runtime.refreshState(resource.id)).toBe("failed"),
    );

    request.mockImplementation(async () => new Response(null, { status: 403 }));
    await expect(
      fixture.runtime.synchronize(resource, true),
    ).rejects.toBeDefined();
    await expect(getMobileReadingCatalog()).rejects.toMatchObject({
      code: "restricted",
    });

    request.mockImplementation(async () => Response.json(books));
    await expect(getMobileReadingCatalog({ refresh: true })).resolves.toEqual(
      books,
    );
  },
);

it("reacquires cached Books reads after an import while the shelf is unmounted", async () => {
  const scope = createCacheScope("https://mobile.test", "account-a");
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(scope);
  fixture = await createMobileLocalFixture(cache);
  const { runtime } = fixture;
  runtime.setAvailable(true);
  const sourceId = "builtin:reading:local";
  const directory = libraryDirectoryLocalResource(request, "en-US");
  const books = libraryPageLocalResource(request, {
    sourceId,
    locale: "en-US",
    limit: 36,
  });
  request.mockImplementation(async () => Response.json({ sources: [] }));
  const loadShelf = () =>
    Promise.all([runtime.synchronize(directory), runtime.synchronize(books)]);
  await loadShelf();
  request.mockClear();

  markMobileUploadShelvesForRefresh(
    createCacheScope("https://mobile.test", "account-b"),
    new Set(["reading"]),
  );
  await loadShelf();
  expect(request).not.toHaveBeenCalled();

  markMobileUploadShelvesForRefresh(scope, new Set(["reading"]));
  await loadShelf();
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenCalledWith(
    expect.stringContaining("source_id=builtin%3Areading%3Alocal"),
    expect.any(Object),
  );
});

it("does not join the pre-upload acquisition when returning to a dedicated shelf", async () => {
  const scope = createCacheScope("https://mobile.test", "account-a");
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(scope);
  fixture = await createMobileLocalFixture(cache);
  const { runtime } = fixture;
  runtime.setAvailable(true);
  const audio = audiobookShelfLocalResource(request);
  const comic = comicShelfLocalResource(request);
  let release!: (response: Response) => void;
  const held = new Promise<Response>((resolve) => {
    release = resolve;
  });
  const emptyAudio = () =>
    Response.json({ items: [], total: 0, limit: 50, offset: 0 });
  const imported = {
    id: "comic-book",
    source_id: "comic:comic-book:0",
    title: "New Panels",
    format: "cbz",
    page_count: 2,
    metadata: {},
  };
  request.mockImplementationOnce(() => held);
  const beforeUpload = runtime.synchronize(comic);
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  request.mockImplementationOnce(async () => emptyAudio());
  await runtime.synchronize(audio);

  request.mockResolvedValueOnce(Response.json({ items: [imported] }));
  markMobileUploadShelvesForRefresh(scope, new Set(["comic"]));
  const revisit = runtime.synchronize(comic);
  release(Response.json({ items: [] }));
  await Promise.all([beforeUpload, revisit, runtime.synchronize(audio)]);

  const context = await runtime.context();
  expect((await comic.read(context)).data?.items).toEqual([imported]);
  expect(request).toHaveBeenCalledTimes(3);
});

it("does not admit another account's saved catalog", async () => {
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(createCacheScope("https://mobile.test", "account-a"));
  fixture = await createMobileLocalFixture(cache);
  fixture.runtime.setAvailable(true);
  request.mockImplementation(async () => Response.json({ items: [] }));
  await expect(getMobileReadingCatalog()).resolves.toEqual({ items: [] });

  cache.dispose();
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(createCacheScope("https://mobile.test", "account-b"));
  await fixture.reopen(cache);
  await expect(getMobileReadingCatalog()).rejects.toMatchObject({
    code: "missing",
  });
});

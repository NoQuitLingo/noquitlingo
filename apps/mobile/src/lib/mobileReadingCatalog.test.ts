import { afterEach, expect, it, vi } from "vitest";
import {
  ClientReadCache,
  createCacheScope,
  createMemoryCacheStorage,
  epubStudyCatalogResource,
} from "@lumoralingo/shared/client-cache";
import {
  libraryDirectoryLocalResource,
  libraryPageLocalResource,
  snapshotLocalResource,
} from "@lumoralingo/shared/local-data";
import {
  createMobileLocalFixture,
  type MobileLocalFixture,
} from "../test/localDataFixture";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
let cache: ClientReadCache;
let fixture: MobileLocalFixture | undefined;
vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
  authFetch: request,
}));
vi.mock("./mobileClientCache", () => ({ getMobileClientCache: () => cache }));
vi.mock("../i18n/mobileI18n", () => ({
  getResolvedMobileUiLocale: () => "en-US",
}));
import {
  getMobileReadingCatalog,
  markMobileBooksForRefresh,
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

  markMobileBooksForRefresh(
    createCacheScope("https://mobile.test", "account-b"),
  );
  await loadShelf();
  expect(request).not.toHaveBeenCalled();

  markMobileBooksForRefresh(scope);
  await loadShelf();
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenCalledWith(
    expect.stringContaining("source_id=builtin%3Areading%3Alocal"),
    expect.any(Object),
  );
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

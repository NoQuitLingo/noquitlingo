import { afterEach, expect, it, vi } from "vitest";
import {
  ClientReadCache,
  createCacheScope,
  createMemoryCacheStorage,
  epubStudyCatalogResource,
} from "@noquitlingo/shared/client-cache";
import { snapshotLocalResource } from "@noquitlingo/shared/local-data";
import {
  businessJson,
  createWebLocalFixture,
  type WebLocalFixture,
} from "../../test/localDataFixture";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
let cache: ClientReadCache;
let fixture: WebLocalFixture | undefined;
vi.mock("../../api/auth", () => ({
  authFetch: request,
  apiGet: vi.fn(),
  apiPost: vi.fn(),
}));
vi.mock("../../lib/webClientCache", () => ({ getWebClientCache: () => cache }));
vi.mock("../../utils/desktopBridge", () => ({ isDesktopRuntime: () => false }));
vi.mock("../../utils/contentProgressAdapter", () => ({
  contentProgressAdapter: {},
}));
vi.mock("../../utils/readingContentAdapter", () => ({}));
vi.mock("../../api/dictionary", () => ({ dictionaryApi: {} }));
import sentenceStudyApi from "./api";

afterEach(() => {
  fixture?.dispose();
  fixture = undefined;
  cache?.dispose();
  vi.restoreAllMocks();
});

it("reopens an acquired Study catalog offline and withdraws it after a confirmed denial", async () => {
  const scope = createCacheScope("https://study.test", "account-a");
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(scope);
  fixture = await createWebLocalFixture(cache);
  const books = {
    items: [{ id: "book", title: "Saved Book", size_bytes: 42 }],
  };
  request.mockImplementation(async () => businessJson(books));
  await expect(sentenceStudyApi.getBooks()).resolves.toEqual(books);
  expect(request).toHaveBeenCalledWith(
    "/api/content/catalog/epub",
    expect.any(Object),
  );

  cache.dispose();
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(scope);
  request.mockRejectedValue(new TypeError("offline"));
  await fixture.reopen(cache, true);
  await expect(sentenceStudyApi.getBooks()).resolves.toEqual(books);
  const resource = snapshotLocalResource(
    "library",
    epubStudyCatalogResource(request),
  );
  await vi.waitFor(() =>
    expect(fixture!.runtime.refreshState(resource.id)).toBe("failed"),
  );

  request.mockResolvedValue(new Response(null, { status: 403 }));
  await expect(
    fixture.runtime.synchronize(resource, true),
  ).rejects.toBeDefined();
  await expect(sentenceStudyApi.getBooks()).rejects.toMatchObject({
    code: "restricted",
  });
});

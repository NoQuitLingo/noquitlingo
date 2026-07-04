import { beforeEach, describe, expect, it, vi } from "vitest";

const { authApiMock, desktopBridgeMock, readingContentAdapterMock } =
  vi.hoisted(() => ({
    authApiMock: {
      apiGet: vi.fn(),
      apiPost: vi.fn(),
    },
    desktopBridgeMock: {
      isDesktopRuntime: vi.fn(),
    },
    readingContentAdapterMock: {
      pickAndImportDesktopLocalTextContent: vi.fn(),
    },
  }));

vi.mock("../api/auth", () => ({
  apiGet: authApiMock.apiGet,
  apiPost: authApiMock.apiPost,
}));

vi.mock("./desktopBridge", () => desktopBridgeMock);

vi.mock("./readingContentAdapter", () => readingContentAdapterMock);

import { sourceLibraryAdapter } from "./sourceLibraryAdapter";

describe("sourceLibraryAdapter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    desktopBridgeMock.isDesktopRuntime.mockReturnValue(false);
    readingContentAdapterMock.pickAndImportDesktopLocalTextContent.mockResolvedValue(
      null,
    );
  });

  it("delegates source library business data to shared source APIs", async () => {
    authApiMock.apiGet
      .mockResolvedValueOnce({
      schema_version: "1.0",
      sources: [],
      })
      .mockResolvedValueOnce({
      schema_version: "1.0",
      items: [],
      })
      .mockResolvedValueOnce({
      schema_version: "1.0",
      scope: "reading",
      status: "idle",
      rerun_requested: false,
      generation: 3,
      stats: {},
      });
    authApiMock.apiPost
      .mockResolvedValueOnce({
      schema_version: "1.0",
      scope: "reading",
      scopes: ["reading"],
      wait: false,
      results: {},
      })
      .mockResolvedValueOnce({
      path: "/reading",
      query: { book_id: "local-book" },
      });

    await sourceLibraryAdapter.getLocalSourceLibrary({ itemsLimit: 0 });
    await sourceLibraryAdapter.listDownloads();
    await sourceLibraryAdapter.getContentIndexStatus({ scope: "reading" });
    await sourceLibraryAdapter.refreshContentIndex({
      scope: "reading",
      wait: false,
    });
    await expect(sourceLibraryAdapter.openItem(42, "reading")).resolves.toEqual({
      path: "/reading",
      query: { book_id: "local-book" },
    });

    expect(authApiMock.apiGet).toHaveBeenCalledWith(
      "/api/content/local-source-library?items_limit=0",
    );
    expect(authApiMock.apiGet).toHaveBeenCalledWith("/api/downloads");
    expect(authApiMock.apiGet).toHaveBeenCalledWith(
      "/api/content/index/status?scope=reading",
    );
    expect(authApiMock.apiPost).toHaveBeenCalledWith(
      "/api/content/index/refresh?scope=reading&wait=false",
      {},
    );
    expect(authApiMock.apiPost).toHaveBeenCalledWith(
      "/api/shelf/items/42/open",
      { mode: "reading" },
    );
  });

  it("exposes local text import only in desktop runtime and delegates to Python-backed reading import", async () => {
    expect(sourceLibraryAdapter.canImportLocalTextContent()).toBe(false);
    await expect(sourceLibraryAdapter.importLocalTextContent()).resolves.toBeNull();
    expect(
      readingContentAdapterMock.pickAndImportDesktopLocalTextContent,
    ).not.toHaveBeenCalled();

    desktopBridgeMock.isDesktopRuntime.mockReturnValue(true);
    readingContentAdapterMock.pickAndImportDesktopLocalTextContent.mockResolvedValueOnce({
      item: { id: "plain-text-item", title: "Notes" },
      unit: { source_id: "plain_text:plain-text-item:0", title: "Notes" },
    });

    expect(sourceLibraryAdapter.canImportLocalTextContent()).toBe(true);
    await expect(sourceLibraryAdapter.importLocalTextContent()).resolves.toMatchObject({
      item: { id: "plain-text-item" },
    });
    expect(
      readingContentAdapterMock.pickAndImportDesktopLocalTextContent,
    ).toHaveBeenCalledTimes(1);
  });
});

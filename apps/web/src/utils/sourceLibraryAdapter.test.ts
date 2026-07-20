import { beforeEach, describe, expect, it, vi } from "vitest";

const { authApiMock } =
  vi.hoisted(() => ({
    authApiMock: {
      apiGet: vi.fn(),
      apiPost: vi.fn(),
    },
  }));

vi.mock("../api/auth", () => ({
  apiGet: authApiMock.apiGet,
  apiPost: authApiMock.apiPost,
}));

import { sourceLibraryAdapter } from "./sourceLibraryAdapter";

describe("sourceLibraryAdapter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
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

  it("does not expose local text import methods from the source library", () => {
    expect("canImportLocalTextContent" in sourceLibraryAdapter).toBe(false);
    expect("importLocalTextContent" in sourceLibraryAdapter).toBe(false);
  });

  it("passes a shelf search query to the shared source API", async () => {
    authApiMock.apiGet.mockResolvedValue({ schema_version: "1.0", sources: [] });

    await sourceLibraryAdapter.getLocalSourceLibrary({
      sourceId: "builtin:reading:local",
      searchQuery: "Course 101",
      itemsLimit: 36,
      itemsOffset: 0,
    });

    expect(authApiMock.apiGet).toHaveBeenCalledWith(
      "/api/content/local-source-library?source_id=builtin%3Areading%3Alocal&search_query=Course+101&items_limit=36&items_offset=0",
    );
  });
});

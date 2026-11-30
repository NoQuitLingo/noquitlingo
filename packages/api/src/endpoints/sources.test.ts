import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiGetMock, apiPostMock } = vi.hoisted(() => ({
  apiGetMock: vi.fn(),
  apiPostMock: vi.fn(),
}));

vi.mock("../auth", () => ({
  apiGet: apiGetMock,
  apiPost: apiPostMock,
}));

import { sourcesApi } from "./sources";

describe("sourcesApi", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("requests paged results from the full shelf search", async () => {
    apiGetMock.mockResolvedValue({ schema_version: "1.0", sources: [] });

    await sourcesApi.getLocalSourceLibrary({
      sourceId: "builtin:reading:local",
      collectionKey: "manual:course",
      searchQuery: "Course 101",
      itemsLimit: 36,
      itemsOffset: 0,
      includeCollections: false,
    });

    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/content/local-source-library?source_id=builtin%3Areading%3Alocal&collection_key=manual%3Acourse&search_query=Course+101&items_limit=36&items_offset=0&include_collections=false",
    );
  });

  it("requests an exact shelf item with cancellation support", async () => {
    apiGetMock.mockResolvedValue({ schema_version: "1.0", sources: [] });
    const signal = new AbortController().signal;

    await sourcesApi.getLocalSourceLibrary(
      {
        sourceId: "builtin:reading:local",
        itemId: "book:chaptered",
        itemsLimit: 1,
        itemsOffset: 0,
        includeCollections: false,
      },
      signal,
    );

    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/content/local-source-library?source_id=builtin%3Areading%3Alocal&item_id=book%3Achaptered&items_limit=1&items_offset=0&include_collections=false",
      { signal },
    );
  });

  it("preserves the caller's authorization guard on AI collection requests", async () => {
    apiPostMock.mockResolvedValue({ schema_version: "1.0" });
    const signal = new AbortController().signal;
    const isCurrent = () => true;

    await sourcesApi.previewLibraryCollectionAI(
      {
        source_id: "builtin:reading:local",
        instruction: "Group by topic",
      },
      signal,
      isCurrent,
    );
    await sourcesApi.applyLibraryCollectionAI(
      {
        source_id: "builtin:reading:local",
        instruction: "Group by topic",
        inventory_fingerprint: "inventory",
        collections: [],
      },
      signal,
      isCurrent,
    );
    await sourcesApi.previewPendingLibraryCollectionAI(
      { source_id: "builtin:reading:local" },
      signal,
      isCurrent,
    );
    await sourcesApi.applyPendingLibraryCollectionAI(
      {
        source_id: "builtin:reading:local",
        inventory_fingerprint: "inventory",
        collection_fingerprint: "collections",
        pending_item_ids: ["book-1"],
        existing_assignments: [],
        proposed_collections: [],
      },
      signal,
      isCurrent,
    );

    expect(apiPostMock).toHaveBeenNthCalledWith(
      1,
      "/api/content/library-collections/ai/preview",
      {
        source_id: "builtin:reading:local",
        instruction: "Group by topic",
      },
      { signal, isCurrent },
    );
    expect(apiPostMock).toHaveBeenNthCalledWith(
      2,
      "/api/content/library-collections/ai/apply",
      expect.objectContaining({ inventory_fingerprint: "inventory" }),
      { signal, isCurrent },
    );
    expect(apiPostMock).toHaveBeenNthCalledWith(
      3,
      "/api/content/library-collections/ai/pending/preview",
      { source_id: "builtin:reading:local" },
      { signal, isCurrent },
    );
    expect(apiPostMock).toHaveBeenNthCalledWith(
      4,
      "/api/content/library-collections/ai/pending/apply",
      expect.objectContaining({ pending_item_ids: ["book-1"] }),
      { signal, isCurrent },
    );
  });
});

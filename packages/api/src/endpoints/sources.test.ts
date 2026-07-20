import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiGetMock } = vi.hoisted(() => ({
  apiGetMock: vi.fn(),
}));

vi.mock("../auth", () => ({
  apiGet: apiGetMock,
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
    });

    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/content/local-source-library?source_id=builtin%3Areading%3Alocal&collection_key=manual%3Acourse&search_query=Course+101&items_limit=36&items_offset=0",
    );
  });
});

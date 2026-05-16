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

  it("keeps the default shelf request lightweight", async () => {
    apiGetMock.mockResolvedValue({ items: [] });

    await sourcesApi.getShelf(6);

    expect(apiGetMock).toHaveBeenCalledWith("/api/subscriptions/6/shelf");
  });

  it("requests cover payload only when explicitly enabled", async () => {
    apiGetMock.mockResolvedValue({ items: [] });

    await sourcesApi.getShelf(6, { includeCover: true });

    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/subscriptions/6/shelf?include_cover=true",
    );
  });

  it("can explicitly request a lightweight shelf", async () => {
    apiGetMock.mockResolvedValue({ items: [] });

    await sourcesApi.getShelf(6, { includeCover: false });

    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/subscriptions/6/shelf?include_cover=false",
    );
  });

  it("requests collection-scoped source summaries", async () => {
    apiGetMock.mockResolvedValue({ collections: {} });

    await sourcesApi.getSourceSummary({ collection: "reading", previewLimit: 5000 });

    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/content/source-summary?collection=reading&preview_limit=5000",
    );
  });
});

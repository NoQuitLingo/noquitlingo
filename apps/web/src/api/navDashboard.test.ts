import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => ({
  apiGet: vi.fn(),
}));

vi.mock("./auth", () => authMock);

import {
  getContinueItems,
  getDownloads,
  getEpubCatalog,
  getEpubUnitsWithStatus,
  getPodcastFeeds,
  getSourceSummary,
} from "./navDashboard";

describe("navDashboard API adapter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("delegates dashboard data to shared backend endpoints", async () => {
    authMock.apiGet.mockResolvedValue({});

    await getDownloads();
    await getEpubCatalog();
    await getContinueItems();
    await getSourceSummary({ collection: "reading", previewLimit: 2 });
    await getPodcastFeeds();
    await getEpubUnitsWithStatus("book-1");

    expect(authMock.apiGet).toHaveBeenCalledWith("/api/downloads");
    expect(authMock.apiGet).toHaveBeenCalledWith("/api/content/catalog/epub");
    expect(authMock.apiGet).toHaveBeenCalledWith("/api/content/continue");
    expect(authMock.apiGet).toHaveBeenCalledWith(
      "/api/content/source-summary?collection=reading&preview_limit=2",
    );
    expect(authMock.apiGet).toHaveBeenCalledWith("/api/podcast/feeds");
    expect(authMock.apiGet).toHaveBeenCalledWith(
      "/api/content/units/epub?item_id=book-1&include_status=true",
    );
  });

  it("omits optional source summary params when they are not provided", async () => {
    authMock.apiGet.mockResolvedValue({});

    await getSourceSummary();

    expect(authMock.apiGet).toHaveBeenCalledWith("/api/content/source-summary");
  });
});

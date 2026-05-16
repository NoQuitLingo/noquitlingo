import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./auth", () => ({
  apiGet: vi.fn(async () => ({ items: [] })),
}));

import { apiGet } from "./auth";
import { getSourceSummary, getSubscriptionShelf } from "./navDashboard";

const mockedApiGet = vi.mocked(apiGet);

describe("getSubscriptionShelf", () => {
  beforeEach(() => {
    mockedApiGet.mockClear();
  });

  it("keeps the default shelf request lightweight", async () => {
    await getSubscriptionShelf(6);

    expect(mockedApiGet).toHaveBeenCalledWith("/api/subscriptions/6/shelf");
  });

  it("requests cover payload only when explicitly enabled", async () => {
    await getSubscriptionShelf(6, { includeCover: true });

    expect(mockedApiGet).toHaveBeenCalledWith(
      "/api/subscriptions/6/shelf?include_cover=true",
    );
  });

  it("can explicitly request a lightweight shelf", async () => {
    await getSubscriptionShelf(6, { includeCover: false });

    expect(mockedApiGet).toHaveBeenCalledWith(
      "/api/subscriptions/6/shelf?include_cover=false",
    );
  });

  it("requests collection-scoped source summaries", async () => {
    await getSourceSummary({ collection: "reading", previewLimit: 5000 });

    expect(mockedApiGet).toHaveBeenCalledWith(
      "/api/content/source-summary?collection=reading&preview_limit=5000",
    );
  });
});

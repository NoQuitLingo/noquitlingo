import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiGetMock } = vi.hoisted(() => ({
  apiGetMock: vi.fn(),
}));

vi.mock("../auth", () => ({
  apiGet: apiGetMock,
}));

import { readingApi } from "./reading";

describe("readingApi", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("requests EPUB units through a query item id", async () => {
    apiGetMock.mockResolvedValue({ units: [] });

    await readingApi.getArticlesWithStatus(
      "01_economist/te_2026.02.28/TheEconomist.2026.02.28.epub",
    );

    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/content/units/epub?item_id=01_economist%2Fte_2026.02.28%2FTheEconomist.2026.02.28.epub&include_status=true&mode=reading",
    );
  });
});

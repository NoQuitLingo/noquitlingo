import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./auth", () => ({
  apiGet: vi.fn(async () => ({ units: [] })),
  apiPut: vi.fn(),
}));

import { apiGet } from "./auth";
import { getEpubUnitsWithStatus } from "./reading";

const mockedApiGet = vi.mocked(apiGet);

describe("reading api", () => {
  beforeEach(() => {
    mockedApiGet.mockClear();
  });

  it("requests EPUB units through a query item id", async () => {
    await getEpubUnitsWithStatus(
      "01_economist/te_2026.02.28/TheEconomist.2026.02.28.epub",
    );

    expect(mockedApiGet).toHaveBeenCalledWith(
      "/api/content/units/epub?item_id=01_economist%2Fte_2026.02.28%2FTheEconomist.2026.02.28.epub&include_status=true&mode=reading",
    );
  });

  it("passes pagination parameters for reading unit pages", async () => {
    await getEpubUnitsWithStatus("book-one", { limit: 80, offset: 160 });

    expect(mockedApiGet).toHaveBeenCalledWith(
      "/api/content/units/epub?item_id=book-one&include_status=true&mode=reading&limit=80&offset=160",
    );
  });
});

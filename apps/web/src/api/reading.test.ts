import { beforeEach, describe, expect, it, vi } from "vitest";

// Both the local wrapper and endpoint module share these transport primitives.
vi.mock("../../../../packages/api/src/auth", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
  apiGet: vi.fn(async () => ({ units: [] })),
  apiPut: vi.fn(),
}));
vi.mock("./auth", async (original) => {
  const { apiGet, apiPut } = await import("@lumoralingo/api");
  return { ...(await original<typeof import("./auth")>()), apiGet, apiPut };
});

import { apiGet } from "./auth";
import { getEpubUnitsWithStatus, getReadingBundle } from "./reading";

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

  it("keeps reading bundle requests sentence-inclusive by default", async () => {
    await getReadingBundle("epub:book-one:0");

    expect(mockedApiGet).toHaveBeenCalledWith(
      "/api/content/bundle?source_id=epub%3Abook-one%3A0",
    );
  });

  it("can request reading bundles without flattened sentences", async () => {
    await getReadingBundle("epub:book-one:0", { includeSentences: false });

    expect(mockedApiGet).toHaveBeenCalledWith(
      "/api/content/bundle?source_id=epub%3Abook-one%3A0&include_sentences=false",
    );
  });
});

import { describe, expect, it } from "vitest";

import { createComicLookupContextEvent } from "./ComicReaderView";

describe("ComicReaderView Context adapter", () => {
  it("maps an OCR token lookup to comic.lookup.v1", () => {
    expect(
      createComicLookupContextEvent({
        resource: {
          type: "comic",
          id: "comic:aurora:0",
          title: "Aurora",
        },
        pageIndex: 6,
        term: "dawn",
        sentence: "A new dawn is coming.",
        regionId: "region-2",
      }),
    ).toMatchObject({
      type: "comic.lookup.v1",
      sourceId: "web:comic-reader",
      payload: {
        pageIndex: 6,
        pageNumber: 7,
        term: "dawn",
        regionId: "region-2",
      },
    });
  });
});

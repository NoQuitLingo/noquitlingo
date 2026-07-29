import { describe, expect, it } from "vitest";

import { normalizePdfPages } from "./pdfReaderState";

describe("pdfReaderState", () => {
  it("uses canonical page refs ahead of PDF compatibility blocks", () => {
    expect(
      normalizePdfPages({
        id: "pdf:sample:0",
        source_type: "pdf",
        title: "Sample",
        metadata: {
          page_refs: [
            {
              index: 0,
              asset_path: "canonical/pages/0",
              width: 800,
              height: 1000,
            },
          ],
        },
        blocks: [
          {
            type: "image",
            page_index: 0,
            image_path: "compatibility/pages/0",
            image_width: 400,
            image_height: 500,
          },
        ],
      }),
    ).toEqual([
      {
        index: 0,
        assetPath: "canonical/pages/0",
        width: 800,
        height: 1000,
        alt: "Page 1",
      },
    ]);
  });

  it("falls back to sorted PDF image blocks when page refs are unusable", () => {
    expect(
      normalizePdfPages({
        id: "pdf:sample:0",
        source_type: "pdf",
        title: "Sample",
        metadata: { page_refs: [{ index: 0, asset_path: "" }] },
        blocks: [
          {
            type: "image",
            page_index: 2,
            image_path: "compatibility/pages/2",
            alt: "Page three",
          },
          {
            type: "image",
            page_index: 0,
            image_path: "compatibility/pages/0",
            alt: "Page one",
          },
        ],
      }),
    ).toEqual([
      {
        index: 0,
        assetPath: "compatibility/pages/0",
        width: undefined,
        height: undefined,
        alt: "Page one",
      },
      {
        index: 2,
        assetPath: "compatibility/pages/2",
        width: undefined,
        height: undefined,
        alt: "Page three",
      },
    ]);
  });
});

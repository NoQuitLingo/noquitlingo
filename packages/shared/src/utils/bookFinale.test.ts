import { expect, it } from "vitest";
import { isFinalBookChapter } from "./bookFinale";

it("recognizes the final indexed chapter before live learning state arrives", () => {
  expect(
    isFinalBookChapter("epub:book@u21:13", {
      chapter_index: 13,
      total_chapters: 14,
    }),
  ).toBe(true);
  expect(
    isFinalBookChapter("epub:single@u21:0", {
      chapter_index: 0,
      total_chapters: 1,
    }),
  ).toBe(true);
});

it.each([
  ["epub:book@u21:12", { chapter_index: 12, total_chapters: 14 }],
  ["epub:book@u21:12", { chapter_index: 13, total_chapters: 14 }],
  ["epub:book@u21:13", { chapter_index: 13 }],
  ["epub:book@u21:0", { chapter_index: 0, total_chapters: 0 }],
  ["plain_text:book:0", { chapter_index: 0, total_chapters: 1 }],
])(
  "does not guess completion from incomplete or mismatched metadata: %s",
  (id, metadata) => {
    expect(isFinalBookChapter(id, metadata)).toBe(false);
  },
);

it("honors explicit live navigation over retained counts", () => {
  expect(
    isFinalBookChapter(
      "epub:book@u21:13",
      {
        chapter_index: 13,
        total_chapters: 14,
      },
      { next: { source_id: "epub:book@u21:14", title: "Next" } },
    ),
  ).toBe(false);
  expect(
    isFinalBookChapter("epub:book@u21:13", undefined, { next: null }),
  ).toBe(true);
});

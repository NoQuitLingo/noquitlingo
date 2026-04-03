import { describe, expect, it } from "vitest";

import {
  removeLeadingDuplicateTitleHeading,
  shouldSuppressDuplicateHeading,
} from "./titleDedup";

describe("shouldSuppressDuplicateHeading", () => {
  it("suppresses first heading when it repeats article title", () => {
    expect(
      shouldSuppressDuplicateHeading(
        "How To Learn Faster",
        "How To Learn Faster",
        0,
      ),
    ).toBe(true);
  });

  it("keeps heading when text differs from article title", () => {
    expect(
      shouldSuppressDuplicateHeading("Part I", "How To Learn Faster", 0),
    ).toBe(false);
  });

  it("keeps later matching headings to avoid hiding real sections", () => {
    expect(
      shouldSuppressDuplicateHeading(
        "How To Learn Faster",
        "How To Learn Faster",
        4,
      ),
    ).toBe(false);
  });

  it("normalizes casing and extra spaces before comparison", () => {
    expect(
      shouldSuppressDuplicateHeading(
        "  how to   LEARN faster  ",
        "How To Learn Faster",
        0,
      ),
    ).toBe(true);
  });
});

describe("removeLeadingDuplicateTitleHeading", () => {
  it("removes first heading block when it duplicates title", () => {
    const blocks = [
      { type: "heading", text: "How To Learn Faster" },
      { type: "paragraph", sentences: ["One."] },
    ];
    const next = removeLeadingDuplicateTitleHeading(
      blocks,
      "How To Learn Faster",
    );

    expect(next).toHaveLength(1);
    expect(next[0]?.type).toBe("paragraph");
  });

  it("keeps blocks unchanged when first heading differs", () => {
    const blocks = [
      { type: "heading", text: "Part I" },
      { type: "paragraph", sentences: ["One."] },
    ];
    const next = removeLeadingDuplicateTitleHeading(
      blocks,
      "How To Learn Faster",
    );

    expect(next).toEqual(blocks);
  });
});

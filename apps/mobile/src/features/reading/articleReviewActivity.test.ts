import { describe, expect, it } from "vitest";

import { buildArticleReviewActivityItem } from "./articleReviewActivity";

describe("buildArticleReviewActivityItem", () => {
  it("uses only the successful domain session response as timing context", () => {
    expect(
      buildArticleReviewActivityItem(
        {
          session_id: 77,
          item: {
            id: 42,
            source_type: "epub",
            unit_source_id: "epub:book@chapter:3",
          },
        },
        42,
      ),
    ).toEqual({
      reviewKind: "article",
      reviewItemId: "42",
      reviewMode: "due",
      sourceType: "epub",
      sourceId: "epub:book@chapter:3",
      reviewSessionId: "77",
    });
  });

  it.each([
    [
      {
        session_id: null,
        item: { id: 42, source_type: "epub", unit_source_id: "epub:book:3" },
      },
      42,
    ],
    [
      {
        session_id: 77,
        item: { id: 43, source_type: "epub", unit_source_id: "epub:book:3" },
      },
      42,
    ],
    [
      {
        session_id: 77,
        item: { id: 42, source_type: "", unit_source_id: "epub:book:3" },
      },
      42,
    ],
    [
      {
        session_id: 77,
        item: { id: 42, source_type: "epub", unit_source_id: "" },
      },
      42,
    ],
  ])(
    "rejects incomplete or mismatched session authority",
    (response, expectedItemId) => {
      expect(
        buildArticleReviewActivityItem(response, expectedItemId),
      ).toBeNull();
    },
  );
});

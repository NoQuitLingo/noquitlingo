import { describe, expect, it } from "vitest";

import {
  buildReadingArticleRoute,
  buildReadingContentReviewRoute,
  getNextReadingContentReviewRoute,
  isReadingMarkerModeRouteEnabled,
  normalizeInitialReadingBookId,
  shouldUsePinnedReadingRendererForRoute,
} from "./readingEntryRoute";

describe("reading entry route helpers", () => {
  it("keeps the backend-provided book id as the initial reading library selection", () => {
    expect(normalizeInitialReadingBookId("the-economist-2026")).toBe(
      "the-economist-2026",
    );
    expect(normalizeInitialReadingBookId(["first", "second"])).toBe("first");
  });

  it("keeps homepage resume requests on the virtualized prose renderer", () => {
    expect(
      shouldUsePinnedReadingRendererForRoute({
        isPageReader: false,
        requestedRenderer: undefined,
        isContinueResumeRequest: true,
      }),
    ).toBe(false);
  });

  it("allows the pinned renderer only when explicitly requested", () => {
    expect(
      shouldUsePinnedReadingRendererForRoute({
        isPageReader: false,
        requestedRenderer: "pinned",
        isContinueResumeRequest: false,
      }),
    ).toBe(true);
  });

  it("never selects the pinned renderer for page content", () => {
    expect(
      shouldUsePinnedReadingRendererForRoute({
        isPageReader: true,
        requestedRenderer: "pinned",
        isContinueResumeRequest: true,
      }),
    ).toBe(false);
  });

  it("builds the mobile reading detail route from a source id", () => {
    expect(buildReadingArticleRoute("epub:book id:12")).toBe(
      "/reading/epub%3Abook%20id%3A12",
    );
  });

  it("carries the source title snapshot into the mobile reading route", () => {
    expect(buildReadingArticleRoute("epub:book:12", "Example Book")).toBe(
      "/reading/epub%3Abook%3A12?source_title=Example%20Book",
    );
  });

  it("carries manually enabled marker mode into the next reading chapter", () => {
    const nextChapterRoute = buildReadingArticleRoute(
      "epub:book:13",
      "Example Book",
      { markerModeEnabled: true },
    );

    expect(nextChapterRoute).toBe(
      "/reading/epub%3Abook%3A13?source_title=Example%20Book&marker_mode=enabled",
    );
    expect(
      isReadingMarkerModeRouteEnabled(
        new URL(nextChapterRoute, "https://mobile.test").searchParams.get(
          "marker_mode",
        ),
      ),
    ).toBe(true);
  });

  it("does not enable marker mode for a fresh or explicitly disabled route", () => {
    expect(isReadingMarkerModeRouteEnabled(undefined)).toBe(false);
    expect(isReadingMarkerModeRouteEnabled("disabled")).toBe(false);
    expect(isReadingMarkerModeRouteEnabled(["enabled"])).toBe(true);
    expect(
      buildReadingArticleRoute("epub:book:13", "Example Book", {
        markerModeEnabled: false,
      }),
    ).toBe("/reading/epub%3Abook%3A13?source_title=Example%20Book");
  });

  it("builds a mobile article review route for a queue item", () => {
    expect(
      buildReadingContentReviewRoute({
        id: 42,
        unit_source_id: "epub:book id:12",
      }),
    ).toBe(
      "/reading/epub%3Abook%20id%3A12?review_item_id=42&review_mode=content_review",
    );
  });

  it("selects the next article review route after the current item", () => {
    expect(
      getNextReadingContentReviewRoute(
        [
          { id: 42, unit_source_id: "epub:book:1" },
          { id: 43, unit_source_id: "epub:book:2" },
        ],
        42,
        "/(tabs)?tab=reading",
      ),
    ).toBe(
      "/reading/epub%3Abook%3A2?review_item_id=43&review_mode=content_review",
    );
  });

  it("falls back to the reading review tab when there is no next item", () => {
    expect(
      getNextReadingContentReviewRoute(
        [{ id: 42, unit_source_id: "epub:book:1" }],
        42,
        "/(tabs)?tab=reading",
      ),
    ).toBe("/(tabs)?tab=reading");
  });
});

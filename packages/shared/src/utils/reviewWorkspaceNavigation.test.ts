import { expect, it } from "vitest";
import {
  parseReviewBrowseLocation,
  parseReviewPodcastLocation,
  reviewBrowseHref,
  reviewPodcastParams,
  filterReviewChapterEntries,
} from "./reviewWorkspaceNavigation";

it("keeps direct episode entry bounded and explicitly round-trips a broader selection", () => {
  const direct = parseReviewPodcastLocation(
    reviewPodcastParams(3, { clipId: 26, query: "economy" }),
  );
  expect(direct).toMatchObject({
    episodeId: 3,
    initialClipId: 26,
    query: "economy",
    invalid: false,
  });
  expect(direct.scope).toBeUndefined();
  const scope = {
    category: "podcast" as const,
    source_id: "feed:1",
    query: "economy",
  };
  const parsed = parseReviewPodcastLocation(
    new URLSearchParams(
      reviewPodcastParams(3, {
        clipId: 26,
        query: scope.query,
        scope,
        returnTo: "/review?category=podcast&source=feed%3A1",
      }),
    ),
  );
  expect(parsed.scope).toEqual(scope);
  expect(parsed.returnTo).toBe("/review?category=podcast&source=feed%3A1");
  const letterLocation = parseReviewBrowseLocation(
    new URLSearchParams("category=podcast&initial=%23"),
  );
  expect(letterLocation).toMatchObject({ category: "podcast", initial: "#" });
  expect(reviewBrowseHref(letterLocation)).toBe(
    "/review?category=podcast&initial=%23",
  );
});
it("keeps all targets in the current chapter and excludes other chapters", () => {
  const task = {
    key: "reading_target:00000000-0000-4000-8000-000000000001",
    kind: "reading_target" as const,
    learning_language: "en" as const,
    item_id: "00000000-0000-4000-8000-000000000001",
    source_id: "book:1",
    unit_id: "unit:1",
    eligible: true,
    cycle: 0,
    due_at: null,
    queue_kind: null,
  };
  const entries = [
    {
      id: "original",
      kind: "word" as const,
      material_status: "canonical" as const,
      task,
      text: "original",
      context: "Original sentence.",
      sentence_index: 2,
    },
    {
      id: "new-signal",
      kind: "phrase" as const,
      material_status: "canonical" as const,
      task: {
        ...task,
        key: "reading_target:00000000-0000-4000-8000-000000000002",
        item_id: "00000000-0000-4000-8000-000000000002",
      },
      text: "new",
      context: "Another sentence.",
      sentence_index: 3,
    },
    {
      id: "sentence",
      kind: "sentence" as const,
      material_status: "canonical" as const,
      task: {
        ...task,
        key: "reading_target:00000000-0000-4000-8000-000000000003",
        item_id: "00000000-0000-4000-8000-000000000003",
        unit_id: "unit:2",
      },
      text: "Sentence.",
      context: "Sentence.",
      sentence_index: 4,
    },
  ];
  expect(
    filterReviewChapterEntries(entries, task).map((entry) => entry.id),
  ).toEqual(["original", "new-signal"]);
});

it("requires an episode and never treats a queue as a player destination", () => {
  for (const episode of ["", "no", "0", "-1", "1.5"]) {
    expect(
      parseReviewPodcastLocation(new URLSearchParams({ episode })).invalid,
    ).toBe(true);
  }
  expect(
    parseReviewPodcastLocation({ episode: "3", clip: "wrong" }).invalid,
  ).toBe(true);
  expect(parseReviewPodcastLocation({ queue: "due" }).invalid).toBe(true);
  expect(parseReviewPodcastLocation({ clip: "3" }).invalid).toBe(true);
  expect(
    parseReviewPodcastLocation({ returnTo: "//example.org" }).returnTo,
  ).toBe("/review?category=podcast");
});

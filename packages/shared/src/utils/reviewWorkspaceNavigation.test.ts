import { expect, it } from "vitest";
import {
  parseReviewPodcastLocation,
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
});
it("keeps a live Article agenda on its original targets while retaining other tasks", () => {
  const task = {
    key: "reading:1",
    kind: "reading" as const,
    item_id: 1,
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
      kind: "history" as const,
      task,
      text: "original",
      context: "Original sentence.",
      sentence_index: 2,
    },
    {
      id: "new-signal",
      kind: "history" as const,
      task,
      text: "new",
      context: "Another sentence.",
      sentence_index: 3,
    },
    {
      id: "sentence",
      kind: "sentence" as const,
      task: { ...task, key: "sentence:2", kind: "sentence" as const },
      text: "Sentence.",
      context: "Sentence.",
      sentence_index: 4,
    },
  ];
  expect(
    filterReviewChapterEntries(entries, task, [
      {
        query_type: "word",
        normalized_query: "original",
        sentence_index: 2,
        sentence_text: "Original sentence.",
      },
    ]).map((entry) => entry.id),
  ).toEqual(["original", "sentence"]);
});

it("rejects malformed explicit selection without turning it into a legacy start", () => {
  for (const episode of ["", "no", "0", "-1", "1.5"]) {
    expect(
      parseReviewPodcastLocation(new URLSearchParams({ episode })).invalid,
    ).toBe(true);
  }
  expect(
    parseReviewPodcastLocation({ episode: "3", clip: "wrong" }).invalid,
  ).toBe(true);
  expect(parseReviewPodcastLocation({ queue: "due" }).invalid).toBe(false);
  expect(
    parseReviewPodcastLocation({ returnTo: "//example.org" }).returnTo,
  ).toBe("/review?category=podcast");
});

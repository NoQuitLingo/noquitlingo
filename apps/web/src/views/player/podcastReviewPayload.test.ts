import { describe, expect, it } from "vitest";

import { buildPodcastReviewEnqueuePayload } from "./podcastReviewPayload";

describe("buildPodcastReviewEnqueuePayload", () => {
  it("maps local unclear marks into the enqueue request body", () => {
    const payload = buildPodcastReviewEnqueuePayload([
      {
        key: "segment:2:115",
        sentence: "Hard line",
        sentenceIndex: 2,
        sourceId: "podcast:9:2",
        markedAtTime: 11.5,
        startTime: 10,
        endTime: 12,
        markCount: 2,
        jumpCount: 1,
        lastMarkedAt: "2026-04-18T12:00:00Z",
        autoReplayCountUsed: 2,
      },
    ]);

    expect(payload).toEqual({
      unclear_marks: [
        {
          sentence: "Hard line",
          sentence_index: 2,
          source_id: "podcast:9:2",
          marked_at_time: 11.5,
          start_time: 10,
          end_time: 12,
          mark_count: 2,
          jump_count: 1,
          last_marked_at: "2026-04-18T12:00:00Z",
          auto_replay_count_used: 2,
        },
      ],
    });
  });
});

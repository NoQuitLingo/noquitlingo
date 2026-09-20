import { describe, expect, it } from "vitest";

import { buildMediaActivityContribution } from "./buildMediaActivityContribution";

describe("buildMediaActivityContribution", () => {
  it("projects audiobook activity by stable chapter identity", () => {
    const contribution = buildMediaActivityContribution({
      sourceType: "audiobook",
      contentId: "rss-book",
      content: {
        id: "rss-book",
        title: "Chapter title",
        metadata: {
          track_id: "atrk-stable-chapter",
          feed_title: "Book title",
        },
      },
      playback: {
        isPlaying: true,
        positionSec: 12,
        durationSec: 120,
      },
      activeSegmentIndex: 0,
      segments: [
        {
          index: 0,
          text: "Opening sentence.",
          startTime: 0,
          endTime: 4,
        },
      ],
    });

    expect(contribution?.resource).toMatchObject({
      type: "audiobook_chapter",
      id: "atrk-stable-chapter",
      sourceId: "rss-book",
      sourceTitle: "Book title",
    });
  });
});

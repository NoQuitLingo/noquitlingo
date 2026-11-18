import { describe, expect, it, vi } from "vitest";

import { buildMediaActivityContribution } from "./buildMediaActivityContribution";

describe("buildMediaActivityContribution", () => {
  it("prepares immutable transcripts once across speed, position and segment changes", () => {
    const text = vi.fn((index: number) => `Sentence ${index}.`);
    const segments = Array.from({ length: 792 }, (_, index) => ({
      index,
      get text() {
        return text(index);
      },
      startTime: index * 4,
      endTime: index * 4 + 4,
    }));
    const input = {
      sourceType: "podcast",
      contentId: "episode",
      segments,
      activeSegmentIndex: 0,
      playback: {
        isPlaying: true,
        positionSec: 0,
        playbackRate: 1,
        durationSec: 3200,
      },
    };
    const first = buildMediaActivityContribution(input)!;
    text.mockClear();
    const next = buildMediaActivityContribution({
      ...input,
      activeSegmentIndex: 1,
      playback: { ...input.playback, positionSec: 4, playbackRate: 0.75 },
    })!;
    expect(text).not.toHaveBeenCalled();
    expect(next).not.toBe(first);
    expect(next.state).toMatchObject({
      playback: { playbackRate: 0.75, positionSec: 4 },
      activeSegment: { index: 1 },
    });
    buildMediaActivityContribution({ ...input, segments: [...segments] });
    expect(text).toHaveBeenCalledTimes(792);
  });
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

import { describe, expect, it } from "vitest";

import {
  extractPreparedCaptionSegments,
  getPreparedCaptionDisplay,
  hasPreparedCaptionCoverageAtTime,
} from "./preparedCaptionSync";

describe("preparedCaptionSync", () => {
  it("normalizes and sorts timed transcript blocks", () => {
    expect(
      extractPreparedCaptionSegments({
        blocks: [
          {
            type: "audio_segment",
            text: " Second caption ",
            start_time: 8,
            end_time: 12,
          },
          {
            type: "paragraph",
            text: "Not a caption",
            start_time: 0,
            end_time: 1,
          },
          {
            type: "audio_segment",
            text: "First caption",
            start_time: 0,
            end_time: 4,
          },
          {
            type: "audio_segment",
            text: "",
            start_time: 4,
            end_time: 6,
          },
          {
            type: "audio_segment",
            text: "Invalid timing",
            start_time: null,
            end_time: null,
          },
        ],
      }),
    ).toEqual([
      { startTime: 0, endTime: 4, text: "First caption" },
      { startTime: 8, endTime: 12, text: "Second caption" },
    ]);
  });

  it("shows the active caption with recent transcript context", () => {
    const segments = [
      { startTime: 0, endTime: 4, text: "First caption" },
      { startTime: 5, endTime: 9, text: "Second caption" },
      { startTime: 10, endTime: 14, text: "Third caption" },
    ];

    expect(getPreparedCaptionDisplay(segments, 10.5)).toEqual({
      partialText: "Third caption",
      recentSegments: ["First caption", "Second caption"],
    });
  });

  it("rejects a prepared transcript after the playhead passes its coverage", () => {
    const segments = [
      { startTime: 0, endTime: 4, text: "First caption" },
      { startTime: 8, endTime: 12, text: "Second caption" },
    ];

    expect(hasPreparedCaptionCoverageAtTime(segments, 13.5)).toBe(true);
    expect(hasPreparedCaptionCoverageAtTime(segments, 15)).toBe(false);
  });

  it("keeps completed context while the playhead is between captions", () => {
    const segments = [
      { startTime: 0, endTime: 4, text: "First caption" },
      { startTime: 8, endTime: 12, text: "Second caption" },
    ];

    expect(getPreparedCaptionDisplay(segments, 6)).toEqual({
      partialText: "",
      recentSegments: ["First caption"],
    });
  });
});

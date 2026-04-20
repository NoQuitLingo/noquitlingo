import { describe, expect, it } from "vitest";

import * as podcastReviewPlayback from "./podcastReviewPlayback";

const { getPodcastReviewEpisodeId, getPodcastReviewLoopWindow } =
  podcastReviewPlayback;

describe("getPodcastReviewEpisodeId", () => {
  it("does not turn missing values into episode 0", () => {
    expect(getPodcastReviewEpisodeId(null)).toBeNull();
    expect(
      getPodcastReviewEpisodeId({ metadata: {}, content_scope_id: undefined }),
    ).toBeNull();
    expect(getPodcastReviewEpisodeId({ metadata: { episode_id: "" } })).toBeNull();
  });

  it("prefers positive metadata ids and falls back to content scope ids", () => {
    expect(
      getPodcastReviewEpisodeId({
        metadata: { episode_id: "42" },
        content_scope_id: "7",
      }),
    ).toBe(42);

    expect(
      getPodcastReviewEpisodeId({
        metadata: {},
        content_scope_id: "7",
      }),
    ).toBe(7);
  });
});

describe("getPodcastReviewLoopWindow", () => {
  it("keeps replay within the current sentence plus a short tail", () => {
    expect(
      getPodcastReviewLoopWindow({
        start_time_seconds: 12.5,
        end_time_seconds: 15,
      }),
    ).toEqual({
      startTime: 12.5,
      stopTime: 17,
    });
  });

  it("returns null when timing is incomplete", () => {
    expect(
      getPodcastReviewLoopWindow({
        start_time_seconds: null,
        end_time_seconds: 15,
      }),
    ).toBeNull();
  });

  it("clamps the loop tail to the media duration near the episode end", () => {
    const getLoopWindow = getPodcastReviewLoopWindow as unknown as (
      signal: {
        start_time_seconds?: number | null;
        end_time_seconds?: number | null;
      },
      tailSeconds?: number,
      maxStopTimeSeconds?: number | null,
    ) => { startTime: number; stopTime: number } | null;

    expect(
      getLoopWindow(
        {
          start_time_seconds: 95,
          end_time_seconds: 99,
        },
        2,
        100,
      ),
    ).toEqual({
      startTime: 95,
      stopTime: 100,
    });
  });
});

describe("shouldShowPodcastReviewContext", () => {
  it("shows adjacent transcript context after the current sentence is revealed", () => {
    expect(
      (
        podcastReviewPlayback as typeof podcastReviewPlayback & {
          shouldShowPodcastReviewContext?: (
            signalKey: string | null,
            revealedKeys: ReadonlySet<string>,
            contextVisibleKeys: ReadonlySet<string>,
          ) => boolean;
        }
      ).shouldShowPodcastReviewContext?.(
        "podcast:1:2",
        new Set(["podcast:1:2"]),
        new Set(),
      ),
    ).toBe(true);
  });
});

describe("getPodcastReviewTranscriptWindow", () => {
  it("returns only the current sentence before context is revealed", () => {
    expect(
      (
        podcastReviewPlayback as typeof podcastReviewPlayback & {
          getPodcastReviewTranscriptWindow?: (params: {
            previous: string | null;
            current: string | null;
            next: string | null;
            fallbackCurrent: string;
            isContextVisible: boolean;
          }) => Array<{ text: string; isActive: boolean; key: string }>;
        }
      ).getPodcastReviewTranscriptWindow?.({
        previous: "prev",
        current: "current",
        next: "next",
        fallbackCurrent: "fallback",
        isContextVisible: false,
      }),
    ).toEqual([{ key: "current", text: "current", isActive: true }]);
  });

  it("returns previous current and next lines in order once context is visible", () => {
    expect(
      (
        podcastReviewPlayback as typeof podcastReviewPlayback & {
          getPodcastReviewTranscriptWindow?: (params: {
            previous: string | null;
            current: string | null;
            next: string | null;
            fallbackCurrent: string;
            isContextVisible: boolean;
          }) => Array<{ text: string; isActive: boolean; key: string }>;
        }
      ).getPodcastReviewTranscriptWindow?.({
        previous: "prev",
        current: "current",
        next: "next",
        fallbackCurrent: "fallback",
        isContextVisible: true,
      }),
    ).toEqual([
      { key: "previous", text: "prev", isActive: false },
      { key: "current", text: "current", isActive: true },
      { key: "next", text: "next", isActive: false },
    ]);
  });
});

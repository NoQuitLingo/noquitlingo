// @vitest-environment jsdom

import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AudioPlayerActions, AudioPlayerState } from "@lumoralingo/shared";

let virtuosoRenderCount = 0;

vi.mock("react-virtuoso", async () => {
  const ReactModule = await import("react");
  return {
    Virtuoso: ReactModule.forwardRef(
      (props: { itemContent: (index: number) => React.ReactNode }, _ref) => {
        virtuosoRenderCount += 1;
        return <div data-testid="mock-transcript">{props.itemContent(0)}</div>;
      },
    ),
  };
});

import { AudioPlayerUI } from "./AudioContentRenderer";

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  virtuosoRenderCount = 0;
});

const actions: AudioPlayerActions = {
  play: vi.fn(),
  pause: vi.fn(),
  togglePlay: vi.fn(),
  seekTo: vi.fn(),
  seekToSegment: vi.fn(),
  setPlaybackRate: vi.fn(),
  skip: vi.fn(),
  toggleSegmentLoop: vi.fn(),
  setABStart: vi.fn(),
  setABEnd: vi.fn(),
  clearABLoop: vi.fn(),
  toggleABLoop: vi.fn(),
  retry: vi.fn(),
};

const state = (currentTime: number): AudioPlayerState => ({
  isPlaying: true,
  isLoading: false,
  currentTime,
  duration: 180,
  playbackRate: 1,
  activeSegmentIndex: 0,
  progress: (currentTime / 180) * 100,
  loopMode: "off",
  loopStart: null,
  loopEnd: null,
  error: null,
});

describe("AudioPlayerUI transcript render isolation", () => {
  it("updates player time without rebuilding the transcript viewport", () => {
    const sharedProps = {
      bundle: {
        id: "podcast-render-isolation",
        source_type: "podcast" as const,
        title: "Render isolation",
        blocks: [],
      },
      segments: [
        {
          index: 0,
          text: "A stable transcript line.",
          sentences: ["A stable transcript line."],
          startTime: 0,
          endTime: 180,
        },
      ],
      actions,
      getCollocations: () => [],
      onWordClick: vi.fn(),
    };

    const { rerender } = render(
      <AudioPlayerUI {...sharedProps} state={state(1)} />,
    );

    expect(virtuosoRenderCount).toBe(1);

    rerender(<AudioPlayerUI {...sharedProps} state={state(61)} />);

    expect(virtuosoRenderCount).toBe(1);
  });

  it("uses the playback controls' native tooltip style for bookmarks", () => {
    const onToggleSentenceBookmark = vi.fn();
    const segment = {
      index: 0,
      text: "Bookmark this transcript line.",
      sentences: ["Bookmark this transcript line."],
      startTime: 0,
      endTime: 10,
    };

    const { rerender } = render(
      <AudioPlayerUI
        bundle={{
          id: "podcast-bookmark-hint",
          source_type: "podcast",
          title: "Bookmark hint",
          blocks: [],
        }}
        segments={[segment]}
        state={state(1)}
        actions={actions}
        getSentenceKey={() => "sentence-0"}
        onToggleSentenceBookmark={onToggleSentenceBookmark}
      />,
    );

    const bookmarkButton = screen.getByRole("button", {
      name: "Bookmark sentence (B)",
    });

    expect(bookmarkButton.getAttribute("aria-pressed")).toBe("false");
    expect(bookmarkButton.getAttribute("title")).toBe("Save (B)");
    expect(screen.queryByRole("tooltip")).toBeNull();

    fireEvent.click(bookmarkButton);
    expect(onToggleSentenceBookmark).toHaveBeenCalledWith(segment);

    rerender(
      <AudioPlayerUI
        bundle={{
          id: "podcast-bookmark-hint",
          source_type: "podcast",
          title: "Bookmark hint",
          blocks: [],
        }}
        segments={[segment]}
        state={state(1)}
        actions={actions}
        getSentenceKey={() => "sentence-0"}
        onToggleSentenceBookmark={onToggleSentenceBookmark}
        bookmarkedSentenceKeys={new Set(["sentence-0"])}
      />,
    );

    expect(
      screen
        .getByRole("button", { name: "Remove bookmark (B)" })
        .getAttribute("title"),
    ).toBe("Remove (B)");
  });

  it("masks transcript rows without timestamps and remasks a manual peek after playback advances", () => {
    const segment = {
      index: 0,
      text: "Listen before reading this sentence.",
      sentences: ["Listen before reading this sentence."],
      startTime: 5,
      endTime: 10,
    };
    const maskedState = { ...state(7), activeSegmentIndex: 0 };
    const sharedProps = {
      bundle: {
        id: "podcast-masked-transcript",
        source_type: "podcast" as const,
        title: "Masked transcript",
        blocks: [],
      },
      segments: [segment],
      actions,
      transcriptVisibility: "mask" as const,
    };

    const { container, rerender } = render(
      <AudioPlayerUI {...sharedProps} state={maskedState} />,
    );

    const row = container.querySelector<HTMLElement>(
      '[data-audio-segment-index="0"]',
    );
    expect(row?.getAttribute("data-audio-segment-visible")).toBe("false");
    expect(row?.textContent).not.toContain("0:05");
    expect(row?.querySelector('[aria-hidden="true"]')?.className).toContain(
      "blur-[3px]",
    );

    fireEvent.click(row!);

    expect(row?.getAttribute("data-audio-segment-visible")).toBe("true");
    expect(row?.querySelector('[aria-hidden="true"]')).toBeNull();

    rerender(
      <AudioPlayerUI
        {...sharedProps}
        state={{ ...maskedState, activeSegmentIndex: -1 }}
      />,
    );

    expect(
      container
        .querySelector('[data-audio-segment-index="0"]')
        ?.getAttribute("data-audio-segment-visible"),
    ).toBe("false");
  });

  it("keeps replay-window context readable in Mask without exposing its timestamp", () => {
    const { container } = render(
      <AudioPlayerUI
        bundle={{
          id: "podcast-replay-context",
          source_type: "podcast",
          title: "Replay context",
          blocks: [],
        }}
        segments={[
          {
            index: 0,
            text: "Only this replay window is revealed.",
            sentences: ["Only this replay window is revealed."],
            startTime: 65,
            endTime: 70,
          },
        ]}
        state={{ ...state(67), activeSegmentIndex: 0 }}
        actions={actions}
        transcriptVisibility="mask"
        replayRevealedSegmentIndexes={new Set([0])}
      />,
    );

    const row = container.querySelector<HTMLElement>(
      '[data-audio-segment-index="0"]',
    );
    expect(row?.getAttribute("data-audio-segment-visible")).toBe("true");
    expect(row?.getAttribute("data-audio-segment-replay-context")).toBe("true");
    expect(row?.textContent).toContain("Only this replay window is revealed.");
    expect(row?.textContent).not.toContain("1:05");
  });
});

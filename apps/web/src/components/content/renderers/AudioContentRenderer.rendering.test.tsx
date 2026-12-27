// @vitest-environment jsdom

import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AudioPlayerActions, AudioPlayerState } from "@noquitlingo/shared";

let virtuosoRenderCount = 0;
const virtuosoScrollToIndex = vi.fn();

vi.mock("react-virtuoso", async () => {
  const ReactModule = await import("react");
  return {
    Virtuoso: ReactModule.forwardRef(
      (props: { itemContent: (index: number) => React.ReactNode }, ref) => {
        ReactModule.useImperativeHandle(ref, () => ({
          scrollToIndex: virtuosoScrollToIndex,
        }));
        virtuosoRenderCount += 1;
        return <div data-testid="mock-transcript">{props.itemContent(0)}</div>;
      },
    ),
  };
});

import { AudioPlayerUI } from "./AudioContentRenderer";
import { buildAudioSegments } from "../../../views/player/segmentText";

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  virtuosoRenderCount = 0;
  virtuosoScrollToIndex.mockClear();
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
  it("opts into offset word timing without revealing masks or brightening the row in silence", () => {
    const text = "🌧 Rain today.";
    const bundle = {
      id: "podcast:42",
      source_type: "podcast" as const,
      title: "Rain",
      blocks: [
        {
          type: "audio_segment" as const,
          text,
          timed_spans: [
            { text_start: 2, text_end: 6, start_ms: 12100, end_ms: 12700 },
            { text_start: 7, text_end: 12, start_ms: 12800, end_ms: 13500 },
          ],
        },
      ],
    };
    const baseProps = {
      bundle,
      segments: buildAudioSegments(bundle.blocks, bundle.source_type).map(
        (segment) => ({
          ...segment,
          startTime: 13,
          endTime: 15,
        }),
      ),
      subtitleOffsetSeconds: 1,
      actions,
    };
    const { container, rerender } = render(
      <AudioPlayerUI {...baseProps} state={state(13.25)} />,
    );
    const currentWord = () =>
      container.querySelector("[data-active-transcript-span]")?.textContent;
    expect(currentWord()).toBeUndefined();
    expect(container.querySelector("[data-subdued]")).toBeNull();
    const props = { ...baseProps, wordFocusEnabled: true };
    rerender(<AudioPlayerUI {...props} state={state(13.25)} />);
    const rendersAfterOptIn = virtuosoRenderCount;
    expect(currentWord()).toBe("Rain");
    const later = container.querySelector('[data-word="today"] [data-subdued]');
    expect(later?.textContent).toBe("today");
    rerender(<AudioPlayerUI {...props} state={state(13.75)} />);
    expect(currentWord()).toBeUndefined();
    expect(later?.hasAttribute("data-subdued")).toBe(true);
    expect(
      container.querySelector('[data-word="rain"] [data-subdued]')?.textContent,
    ).toBe("Rain");
    rerender(<AudioPlayerUI {...props} state={state(14)} />);
    expect(currentWord()).toBe("today");
    expect(container.querySelector("[data-active-transcript-span]")).toBe(
      later,
    );
    expect(virtuosoRenderCount).toBe(rendersAfterOptIn);
    rerender(
      <AudioPlayerUI
        {...props}
        state={state(14)}
        transcriptVisibility="mask"
      />,
    );
    expect(currentWord()).toBeUndefined();
  });

  it("tracks short words inside a phrase from the media clock without moving its lookup target", () => {
    vi.useFakeTimers();
    const text = "Take care.";
    const audio = document.createElement("audio");
    const bundle = {
      id: "podcast:10",
      source_type: "podcast" as const,
      title: "Short",
      blocks: [
        {
          type: "audio_segment" as const,
          text,
          start_time: 0,
          end_time: 1,
          timed_spans: [
            { text_start: 0, text_end: 4, start_ms: 0, end_ms: 100 },
            { text_start: 5, text_end: 9, start_ms: 110, end_ms: 240 },
          ],
        },
      ],
    };
    const props = {
      bundle,
      segments: buildAudioSegments(bundle.blocks, bundle.source_type),
      audioRef: { current: audio },
      wordFocusEnabled: true,
      studyPhraseSet: new Set(["take care"]),
      actions,
    };
    const { container, rerender, unmount } = render(
      <AudioPlayerUI {...props} state={{ ...state(0), playbackRate: 2 }} />,
    );
    try {
      const target = () => container.querySelector("[data-study-phrase]");
      const phrase = target();
      const current = () =>
        phrase?.querySelector("[data-active-transcript-span]")?.textContent;
      expect(current()).toBe("Take");
      act(() => {
        vi.advanceTimersByTime(50);
      }); // stalled clock
      expect(current()).toBe("Take");
      audio.currentTime = 0.12;
      act(() => {
        vi.advanceTimersByTime(50);
      });
      expect(current()).toBe("care");
      expect(target()).toBe(phrase);
      expect(virtuosoRenderCount).toBe(1);
      rerender(
        <AudioPlayerUI
          {...props}
          state={{ ...state(0.12), isPlaying: false }}
        />,
      );
      audio.currentTime = 0.9;
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(current()).toBe("care");
      rerender(
        <AudioPlayerUI
          {...props}
          state={{ ...state(0.105), isPlaying: false }}
        />,
      );
      expect(current()).toBeUndefined();
      expect(phrase?.querySelector("[data-subdued]")).not.toBeNull();
      rerender(
        <AudioPlayerUI
          {...props}
          state={{ ...state(0.01), isPlaying: false }}
        />,
      );
      expect(current()).toBe("Take");
    } finally {
      unmount();
      vi.useRealTimers();
    }
  });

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

  it("does not rebuild transcript rows when the live player replaces its actions", () => {
    const bundle = {
      id: "podcast-live-actions",
      source_type: "podcast" as const,
      title: "Live controls",
      blocks: [],
    };
    const segments = [
      {
        index: 0,
        text: "Stable row.",
        sentences: ["Stable row."],
        startTime: 0,
        endTime: 180,
      },
    ];
    const onAudioSegmentReplay = vi.fn();
    const { rerender } = render(
      <AudioPlayerUI
        bundle={bundle}
        segments={segments}
        state={state(1)}
        actions={actions}
        onAudioSegmentReplay={onAudioSegmentReplay}
      />,
    );
    const latest = {
      ...actions,
      seekToSegment: vi.fn(),
      play: vi.fn(),
      skip: vi.fn(),
    };
    rerender(
      <AudioPlayerUI
        bundle={bundle}
        segments={segments}
        state={{ ...state(61), playbackRate: 0.75 }}
        actions={latest}
        onAudioSegmentReplay={onAudioSegmentReplay}
      />,
    );

    expect(virtuosoRenderCount).toBe(1);
    expect(screen.getByRole("button", { name: "0.75x" }).textContent).toBe(
      "0.75x",
    );
    fireEvent.click(document.querySelector("[data-audio-segment-index]")!);
    expect(latest.seekToSegment).toHaveBeenCalledExactlyOnceWith(0);
    expect(latest.play).toHaveBeenCalledOnce();
    expect(onAudioSegmentReplay).toHaveBeenCalledOnce();
  });

  it("does not scroll the transcript when only visibility changes", () => {
    const sharedProps = {
      bundle: {
        id: "podcast-visibility-anchor",
        source_type: "podcast" as const,
        title: "Visibility anchor",
        blocks: [],
      },
      segments: [
        {
          index: 0,
          text: "Keep this active line anchored.",
          sentences: ["Keep this active line anchored."],
          startTime: 5,
          endTime: 10,
        },
      ],
      state: state(7),
      actions,
    };

    const { rerender } = render(
      <AudioPlayerUI {...sharedProps} transcriptVisibility="show" />,
    );
    virtuosoScrollToIndex.mockClear();

    rerender(<AudioPlayerUI {...sharedProps} transcriptVisibility="mask" />);

    expect(virtuosoScrollToIndex).not.toHaveBeenCalled();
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

  it("preserves the timeline and sentence nodes while blurring them in Mask", () => {
    const segment = {
      index: 0,
      text: "Keep the transcript row at the same height.",
      sentences: ["Keep the transcript row at the same height."],
      startTime: 5,
      endTime: 10,
    };
    const sharedProps = {
      bundle: {
        id: "podcast-stable-timeline-slot",
        source_type: "podcast" as const,
        title: "Stable timeline slot",
        blocks: [],
      },
      segments: [segment],
      state: state(7),
      actions,
    };

    const { container, rerender } = render(
      <AudioPlayerUI {...sharedProps} transcriptVisibility="show" />,
    );
    const shownSlot = container.querySelector<HTMLElement>(
      "[data-audio-segment-timeline-slot]",
    );
    expect(shownSlot).not.toBeNull();
    const shownTime = shownSlot?.querySelector("[data-audio-segment-time]");
    const shownIndicator = shownSlot?.querySelector(
      "[data-audio-segment-playback-indicator]",
    );
    expect(shownIndicator?.className).not.toContain("invisible");
    const shownWord = container.querySelector(
      "[data-audio-segment-text] [data-word]",
    );
    expect(shownWord).not.toBeNull();

    rerender(<AudioPlayerUI {...sharedProps} transcriptVisibility="mask" />);

    const maskedSlot = container.querySelector<HTMLElement>(
      "[data-audio-segment-timeline-slot]",
    );
    expect(maskedSlot).toBe(shownSlot);
    const maskedTime = maskedSlot?.querySelector("[data-audio-segment-time]");
    expect(maskedTime).toBe(shownTime);
    expect(maskedTime?.textContent).toBe("0:05");
    expect(maskedTime?.className).toContain("blur-[3px]");
    expect(maskedTime?.getAttribute("aria-hidden")).toBe("true");
    const maskedIndicator = maskedSlot?.querySelector(
      "[data-audio-segment-playback-indicator]",
    );
    expect(maskedIndicator).toBe(shownIndicator);
    expect(maskedIndicator?.className).toContain("invisible");
    expect(
      container.querySelector("[data-audio-segment-text] [data-word]"),
    ).toBe(shownWord);
  });

  it("keeps a manually revealed sentence visible until Mask is explicitly re-enabled", () => {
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
    expect(row?.textContent).toContain("0:05");
    expect(
      row?.querySelector('[data-audio-segment-text="true"]')?.className,
    ).toContain("blur-[3px]");

    fireEvent.click(row!);

    expect(row?.getAttribute("data-audio-segment-visible")).toBe("true");
    expect(
      row
        ?.querySelector('[data-audio-segment-text="true"]')
        ?.getAttribute("aria-hidden"),
    ).toBeNull();
    expect(
      row?.querySelector("[data-audio-segment-text]")?.hasAttribute("inert"),
    ).toBe(false);
    expect(row?.getAttribute("data-audio-segment-masked")).toBe("true");
    expect(actions.seekToSegment).not.toHaveBeenCalled();
    const revealedTime = row?.querySelector("[data-audio-segment-time]");
    expect(revealedTime?.className).not.toContain("blur-[3px]");
    expect(revealedTime?.getAttribute("aria-hidden")).toBeNull();

    rerender(
      <AudioPlayerUI
        {...sharedProps}
        state={{ ...maskedState, activeSegmentIndex: -1 }}
      />,
    );

    expect(row?.getAttribute("data-audio-segment-visible")).toBe("true");

    rerender(
      <AudioPlayerUI
        {...sharedProps}
        state={maskedState}
        transcriptVisibility="show"
      />,
    );
    rerender(<AudioPlayerUI {...sharedProps} state={maskedState} />);

    const remaskedRow = container.querySelector(
      '[data-audio-segment-index="0"]',
    );
    expect(remaskedRow?.getAttribute("data-audio-segment-visible")).toBe(
      "false",
    );
    const remaskedTime = remaskedRow?.querySelector(
      "[data-audio-segment-time]",
    );
    expect(remaskedTime?.className).toContain("blur-[3px]");
    expect(remaskedTime?.getAttribute("aria-hidden")).toBe("true");
  });

  it("reveals both replay-window text and its timestamp in Mask", () => {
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
    const time = row?.querySelector("[data-audio-segment-time]");
    expect(time?.textContent).toBe("1:05");
    expect(time?.className).not.toContain("blur-[3px]");
    expect(time?.getAttribute("aria-hidden")).toBeNull();
  });
});

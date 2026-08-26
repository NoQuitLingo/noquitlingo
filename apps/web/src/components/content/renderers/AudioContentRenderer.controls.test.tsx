/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AudioPlayerUI } from "./AudioContentRenderer";

afterEach(cleanup);

const noop = vi.fn();

const state = {
  isPlaying: false,
  isLoading: false,
  currentTime: 0,
  duration: 120,
  progress: 0,
  playbackRate: 1,
  activeSegmentIndex: -1,
  loopMode: "off" as const,
  loopStart: 10,
  loopEnd: 20,
};

const segmentLoopState = {
  ...state,
  loopMode: "segment" as const,
};

const actions = {
  togglePlay: noop,
  play: noop,
  pause: noop,
  seekTo: noop,
  seekToSegment: noop,
  skip: noop,
  setPlaybackRate: noop,
  toggleSegmentLoop: noop,
  setABStart: noop,
  setABEnd: noop,
  clearABLoop: noop,
  toggleABLoop: noop,
};

describe("AudioPlayerUI controls", () => {
  it("uses icon-and-text Focus actions while exposing shortcuts and saved state", () => {
    const onFocusMark = vi.fn();
    const onToggleSentenceBookmark = vi.fn();
    const focusSegment = {
      index: 0,
      text: "A sentence to save.",
      sentences: ["A sentence to save."],
      startTime: 0,
      endTime: 5,
    };
    const focusState = { ...state, activeSegmentIndex: 0 };
    const sharedProps = {
      bundle: {
        id: "podcast-focus-actions",
        source_type: "podcast" as const,
        title: "Focus actions",
        blocks: [],
      },
      segments: [focusSegment],
      state: focusState,
      actions,
      hideTranscript: true,
      onFocusMark,
      onToggleSentenceBookmark,
      getSentenceKey: () => "focus-sentence-0",
    };

    const { rerender } = render(<AudioPlayerUI {...sharedProps} />);

    const markButton = screen.getByRole("button", {
      name: "Mark unclear (M)",
    });
    const saveButton = screen.getByRole("button", {
      name: "Save sentence (B)",
    });

    expect(markButton).toHaveTextContent("Mark Unclear");
    expect(markButton).toHaveAttribute("title", "Mark unclear (M)");
    expect(markButton.querySelector("svg")).not.toBeNull();
    expect(saveButton).toHaveTextContent("Save Sentence");
    expect(saveButton).toHaveAttribute("title", "Save sentence (B)");
    expect(saveButton).toHaveAttribute("aria-pressed", "false");
    expect(saveButton.querySelector("svg")).not.toHaveClass("fill-current");
    expect(screen.queryByText(/^M$/)).not.toBeInTheDocument();

    fireEvent.click(markButton);
    fireEvent.click(saveButton);

    expect(onFocusMark).toHaveBeenCalledTimes(1);
    expect(onToggleSentenceBookmark).toHaveBeenCalledWith(focusSegment);

    rerender(
      <AudioPlayerUI
        {...sharedProps}
        bookmarkedSentenceKeys={new Set(["focus-sentence-0"])}
      />,
    );

    const savedButton = screen.getByRole("button", {
      name: "Remove saved sentence (B)",
    });
    expect(savedButton).toHaveTextContent("Saved");
    expect(savedButton).toHaveAttribute("title", "Remove saved sentence (B)");
    expect(savedButton).toHaveAttribute("aria-pressed", "true");
    expect(savedButton.querySelector("svg")).toHaveClass("fill-current");
  });

  it("keeps unavailable Focus actions disabled", () => {
    render(
      <AudioPlayerUI
        bundle={{
          id: "podcast-focus-actions-disabled",
          source_type: "podcast",
          title: "Focus actions disabled",
          blocks: [],
        }}
        segments={[]}
        state={state}
        actions={actions}
        hideTranscript
      />,
    );

    expect(
      screen.getByRole("button", { name: "Mark unclear (M)" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Save sentence (B)" }),
    ).toBeDisabled();
  });

  it("renders loop tools with icon affordances instead of bare abbreviations", () => {
    const { container } = render(
      <AudioPlayerUI
        bundle={{
          id: "audio-1",
          source_type: "audiobook",
          title: "Audio",
          blocks: [],
        }}
        segments={[]}
        state={state}
        actions={actions}
      />,
    );

    const segmentLoop = screen.getByRole("button", {
      name: /loop current subtitle segment/i,
    });
    const setA = screen.getByRole("button", { name: /set a point/i });
    const setB = screen.getByRole("button", { name: /set b point/i });
    const toggleAB = screen.getByRole("button", { name: /toggle a-b loop/i });
    const clearAB = screen.getByRole("button", { name: /clear a-b points/i });

    for (const button of [segmentLoop, setA, setB, toggleAB, clearAB]) {
      expect(button.querySelector("svg")).not.toBeNull();
    }

    expect(
      segmentLoop.querySelector("[data-audio-loop-mobile-label]"),
    )?.toHaveProperty("textContent", "Line");
    expect(
      segmentLoop.querySelector("[data-audio-loop-desktop-label]"),
    )?.toHaveProperty("textContent", "Loop");
    expect(
      container.querySelector("[data-audio-loop-actions]"),
    ).not.toHaveTextContent("Clear");
    expect(
      container.querySelector("[data-audio-loop-status]"),
    ).toContainElement(clearAB);

    expect(
      container.querySelector("[data-audio-player-controls]")?.className,
    ).toContain("flex-col");
    expect(
      container.querySelector("[data-audio-player-controls]")?.className,
    ).not.toContain("sm:flex-row");
    expect(
      container.querySelector("[data-audio-player-controls]")?.className,
    ).not.toContain("md:flex-row");
    expect(
      container.querySelector("[data-audio-player-controls]")?.className,
    ).not.toContain("lg:grid");
    expect(
      container.querySelector("[data-audio-loop-tools]")?.className,
    ).toContain("flex-wrap");
    expect(
      container.querySelector("[data-audio-loop-tools]")?.className,
    ).toContain("justify-center");
    expect(setA.className).toContain("text-action-primary-bg");
    expect(setB.className).toContain("text-action-primary-bg");
    expect(
      container.querySelector("[data-audio-progress-time]"),
    ).toHaveTextContent("0:002:00");
    expect(
      container.querySelector("[data-audio-progress-time]")?.className,
    ).not.toContain("max-w-4xl");
    expect(
      container.querySelector("[data-audio-loop-tools]"),
    ).not.toHaveTextContent("0:00 /2:00");
  });

  it("uses learner-facing copy for the active loop state", () => {
    const { container } = render(
      <AudioPlayerUI
        bundle={{
          id: "audio-1",
          source_type: "audiobook",
          title: "Audio",
          blocks: [],
        }}
        segments={[]}
        state={segmentLoopState}
        actions={actions}
      />,
    );

    expect(
      container.querySelector("[data-audio-loop-status]"),
    ).toHaveTextContent("Loop: Line");
    expect(
      container.querySelector("[data-audio-loop-status]"),
    ).not.toHaveTextContent("SEGMENT");
  });

  it("attributes learner-initiated rewinds to the target segment and waits for an actual loop replay", () => {
    const onAudioSegmentReplay = vi.fn();
    const replaySegment = {
      index: 0,
      text: "Listen to this line again.",
      sentences: ["Listen to this line again."],
      startTime: 4,
      endTime: 8,
    };
    const currentSegment = {
      index: 1,
      text: "The current line.",
      sentences: ["The current line."],
      startTime: 30,
      endTime: 40,
    };

    render(
      <AudioPlayerUI
        bundle={{
          id: "audiobook-replay-context",
          source_type: "audiobook",
          title: "Replay context",
          blocks: [],
        }}
        segments={[replaySegment, currentSegment]}
        state={{
          ...state,
          currentTime: 35,
          activeSegmentIndex: 1,
          loopStart: null,
          loopEnd: null,
        }}
        actions={actions}
        hideTranscript
        onAudioSegmentReplay={onAudioSegmentReplay}
      />,
    );

    fireEvent.click(screen.getByTitle("Jump backward 30s"));
    fireEvent.click(
      screen.getByRole("button", {
        name: /loop current subtitle segment/i,
      }),
    );

    expect(onAudioSegmentReplay).toHaveBeenCalledOnce();
    expect(onAudioSegmentReplay).toHaveBeenCalledWith({
      segmentIndex: 0,
      startSec: 4,
      endSec: 8,
      trigger: "seek",
      triggerDetail: "rewind_30_seconds",
    });
  });
});

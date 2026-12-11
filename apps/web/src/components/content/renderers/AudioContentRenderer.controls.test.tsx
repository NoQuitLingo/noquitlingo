/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-virtuoso", async () => {
  const ReactModule = await import("react");
  return {
    Virtuoso: ReactModule.forwardRef(
      (
        props: {
          totalCount: number;
          itemContent: (index: number) => ReactNode;
        },
        _ref,
      ) => (
        <div data-testid="mock-transcript">
          {Array.from({ length: props.totalCount }, (_, index) => (
            <div key={index}>{props.itemContent(index)}</div>
          ))}
        </div>
      ),
    ),
  };
});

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
  error: null,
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
  retry: noop,
};

describe("AudioPlayerUI controls", () => {
  it("allows audio playback but disables sentence controls without cues", () => {
    render(
      <AudioPlayerUI
        bundle={{
          id: "audio-only",
          source_type: "audiobook",
          title: "Audio only",
          blocks: [],
        }}
        segments={[]}
        state={state}
        actions={actions}
      />,
    );
    expect(screen.getByRole("button", { name: "Play audio" })).toBeEnabled();
    for (const name of [
      "Previous sentence",
      "Next sentence",
      "Loop current subtitle segment",
    ]) {
      expect(screen.getByRole("button", { name })).toBeDisabled();
    }
  });

  it("shows safe playback recovery copy and retries", () => {
    const retry = vi.fn();
    render(
      <AudioPlayerUI
        bundle={{
          id: "audiobook-failure",
          source_type: "audiobook",
          title: "Audio failure",
          blocks: [],
        }}
        segments={[]}
        state={{ ...state, error: "source_unavailable" }}
        actions={{ ...actions, retry }}
      />,
    );

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Audio could not be played.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it("uses the production Podcast action dock with shortcuts and saved state", () => {
    const onPodcastMark = vi.fn();
    const onToggleSentenceBookmark = vi.fn();
    const onClipCurrentMoment = vi.fn();
    const segment = {
      index: 0,
      text: "A sentence to save.",
      sentences: ["A sentence to save."],
      startTime: 0,
      endTime: 5,
    };
    const activeState = { ...state, activeSegmentIndex: 0 };
    const sharedProps = {
      bundle: {
        id: "podcast-intensive-actions",
        source_type: "podcast" as const,
        title: "Intensive actions",
        blocks: [],
      },
      segments: [segment],
      state: activeState,
      actions,
      transcriptVisibility: "mask" as const,
      showPodcastIntensiveControls: true,
      podcastUnclearCount: 3,
      onPodcastMark,
      onToggleSentenceBookmark,
      onClipCurrentMoment,
      getSentenceKey: () => "sentence-0",
    };

    const { container, rerender } = render(<AudioPlayerUI {...sharedProps} />);

    const markButton = screen.getByRole("button", {
      name: "Mark unclear (M)",
    });
    const saveButton = screen.getByRole("button", {
      name: "Save sentence (B)",
    });
    const clipButton = screen.getByRole("button", {
      name: "Clip this moment (C)",
    });

    expect(
      container.querySelector("[data-transcript-action-dock]"),
    ).not.toBeNull();
    expect(markButton).toHaveTextContent("Mark");
    expect(markButton).toHaveAttribute("title", "Mark unclear (M)");
    expect(saveButton).toHaveAttribute("title", "Save sentence (B)");
    expect(saveButton).toHaveAttribute("aria-pressed", "false");
    expect(clipButton).toHaveAttribute("title", "Clip this moment (C)");
    expect(clipButton).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("3 flagged")).toBeInTheDocument();
    expect(screen.queryByText("Transcript")).not.toBeInTheDocument();

    fireEvent.click(markButton);
    fireEvent.click(saveButton);
    fireEvent.click(clipButton);

    expect(onPodcastMark).toHaveBeenCalledTimes(1);
    expect(onToggleSentenceBookmark).toHaveBeenCalledWith(segment);
    expect(onClipCurrentMoment).toHaveBeenCalledTimes(1);

    rerender(
      <AudioPlayerUI
        {...sharedProps}
        bookmarkedSentenceKeys={new Set(["sentence-0"])}
        isCurrentMomentClipped
      />,
    );

    const savedButton = screen.getByRole("button", {
      name: "Remove saved sentence (B)",
    });
    expect(savedButton).toHaveAttribute("aria-pressed", "true");
    expect(savedButton.className.split(/\s+/)).not.toContain(
      "bg-action-primary-bg/10",
    );
    expect(savedButton.querySelector("svg")).toHaveClass("fill-current");
    expect(
      screen.getByRole("button", { name: "Remove Clip (C)" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("shows shortcuts in tooltips for Podcast playback controls", () => {
    render(
      <AudioPlayerUI
        bundle={{
          id: "podcast-shortcut-tooltips",
          source_type: "podcast",
          title: "Shortcut tooltips",
          blocks: [],
        }}
        segments={[]}
        state={state}
        actions={actions}
        showPodcastIntensiveControls
        podcastKeymapMode="vim"
      />,
    );

    expect(screen.getByRole("button", { name: "Play audio" })).toHaveAttribute(
      "title",
      "Play audio (shortcut: Space)",
    );
    expect(
      screen.getByRole("button", { name: "Previous sentence" }),
    ).toHaveAttribute("title", "Previous sentence (shortcut: k)");
    expect(
      screen.getByRole("button", { name: "Next sentence" }),
    ).toHaveAttribute("title", "Next sentence (shortcut: j)");
    expect(
      screen.getByRole("button", {
        name: "Loop current subtitle segment",
      }),
    ).toHaveAttribute("title", "Loop current subtitle segment (shortcut: L)");
    expect(screen.getByRole("button", { name: "1x" })).toHaveAttribute(
      "title",
      "Playback speed (shortcut: - / +)",
    );
  });

  it("does not render the Podcast action dock without transcript segments", () => {
    const { container } = render(
      <AudioPlayerUI
        bundle={{
          id: "podcast-actions-unavailable",
          source_type: "podcast",
          title: "Actions unavailable",
          blocks: [],
        }}
        segments={[]}
        state={state}
        actions={actions}
        transcriptVisibility="mask"
        showPodcastIntensiveControls
        onPodcastMark={vi.fn()}
      />,
    );

    expect(container.querySelector("[data-transcript-action-dock]")).toBeNull();
  });

  it("puts saved loop times on the point buttons and keeps Clear available", () => {
    const clearABLoop = vi.fn();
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
        actions={{ ...actions, clearABLoop }}
      />,
    );

    const segmentLoop = screen.getByRole("button", {
      name: /loop current subtitle segment/i,
    });
    const setA = screen.getByRole("button", { name: "Set A point (0:10)" });
    const setB = screen.getByRole("button", { name: "Set B point (0:20)" });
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
    expect(setA.querySelector("svg")).toHaveTextContent(/^A$/);
    expect(setA).toHaveTextContent("0:10");
    expect(setB.querySelector("svg")).toHaveTextContent(/^B$/);
    expect(setB).toHaveTextContent("0:20");
    expect(toggleAB).toHaveTextContent(/^AB$/);
    expect(container.querySelector("[data-audio-loop-status]")).toBeNull();
    fireEvent.click(clearAB);
    expect(clearABLoop).toHaveBeenCalledOnce();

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

  it("announces the selected loop and disables an invalid A–B range", () => {
    const player = (loopMode: "segment" | "ab", loopEnd: number) => (
      <AudioPlayerUI
        bundle={{
          id: "podcast:7",
          source_type: "podcast",
          title: "Audio",
          blocks: [],
        }}
        segments={[
          {
            index: 0,
            text: "One line",
            sentences: ["One line"],
            startTime: 5,
            endTime: 15,
          },
        ]}
        state={{ ...state, activeSegmentIndex: 0, loopMode, loopEnd }}
        actions={actions}
      />
    );
    const { rerender } = render(player("segment", 20));
    const segment = screen.getByRole("button", {
      name: "Loop current subtitle segment",
      pressed: true,
    });
    const range = screen.getByRole("button", {
      name: "Toggle A-B loop",
      pressed: false,
    });
    expect(range).toBeEnabled();

    rerender(player("ab", 20));
    expect(segment).toHaveAttribute("aria-pressed", "false");
    expect(range).toHaveAttribute("aria-pressed", "true");

    rerender(player("ab", 10));
    expect(range).toBeDisabled();
    expect(range).toHaveAttribute("aria-pressed", "false");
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
        onAudioSegmentReplay={onAudioSegmentReplay}
      />,
    );

    fireEvent.click(screen.getByTitle("Jump backward 30 seconds"));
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

/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AudioPlayerUI } from "./AudioContentRenderer";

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
    expect(container.querySelector("[data-audio-loop-status]")).toContainElement(
      clearAB,
    );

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
    expect(container.querySelector("[data-audio-progress-time]")).toHaveTextContent(
      "0:002:00",
    );
    expect(
      container.querySelector("[data-audio-progress-time]")?.className,
    ).not.toContain("max-w-4xl");
    expect(container.querySelector("[data-audio-loop-tools]")).not.toHaveTextContent(
      "0:00 /2:00",
    );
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

    expect(container.querySelector("[data-audio-loop-status]")).toHaveTextContent(
      "Loop: Line",
    );
    expect(container.querySelector("[data-audio-loop-status]")).not.toHaveTextContent(
      "SEGMENT",
    );
  });
});

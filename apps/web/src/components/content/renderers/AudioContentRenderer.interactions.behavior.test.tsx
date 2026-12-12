import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AudioPlayerActions, AudioPlayerState } from "@lumoralingo/shared";
import { ToastProvider } from "../../ui/Toast";

const scrollToIndex = vi.fn();

vi.mock("react-virtuoso", async () => {
  const ReactModule = await import("react");
  return {
    Virtuoso: ReactModule.forwardRef(
      (
        props: {
          totalCount: number;
          itemContent: (index: number) => React.ReactNode;
          scrollerRef: (node: HTMLDivElement | null) => void;
        },
        ref,
      ) => {
        ReactModule.useImperativeHandle(ref, () => ({ scrollToIndex }));
        return (
          <div ref={props.scrollerRef} data-testid="transcript-scroller">
            {Array.from({ length: props.totalCount }, (_, index) => (
              <div key={index}>{props.itemContent(index)}</div>
            ))}
          </div>
        );
      },
    ),
  };
});

import {
  AudioPlayerUI,
  type AudioTranscriptControls,
} from "./AudioContentRenderer";

const bundle = {
  id: "podcast-intensive-interactions",
  source_type: "podcast" as const,
  title: "Intensive interactions",
  blocks: [],
};
const segments = [
  {
    index: 0,
    text: "Take care when listening.",
    sentences: ["Take care when listening."],
    startTime: 0,
    endTime: 10,
  },
  {
    index: 1,
    text: "The next sentence is here.",
    sentences: ["The next sentence is here."],
    startTime: 10,
    endTime: 20,
  },
  {
    index: 2,
    text: "One more sentence follows.",
    sentences: ["One more sentence follows."],
    startTime: 20,
    endTime: 30,
  },
];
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
const state: AudioPlayerState = {
  isPlaying: true,
  isLoading: false,
  currentTime: 5,
  duration: 120,
  playbackRate: 1,
  activeSegmentIndex: 0,
  progress: (5 / 120) * 100,
  loopMode: "off",
  loopStart: null,
  loopEnd: null,
  error: null,
};
const props = {
  bundle,
  segments,
  state,
  actions,
  transcriptVisibility: "mask" as const,
  showPodcastIntensiveControls: true,
  onPodcastMark: vi.fn(),
  onToggleSentenceBookmark: vi.fn(),
  onClipCurrentMoment: vi.fn(),
};
const row = (index: number) =>
  document.querySelector<HTMLElement>(`[data-audio-segment-index="${index}"]`)!;

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.useRealTimers());

describe("Podcast intensive transcript interactions", () => {
  it("shows a saved marker only when the bookmarked sentence is visible, even off the playing row", () => {
    const player = (
      transcriptVisibility: "mask" | "show",
      bookmarked = true,
    ) => (
      <AudioPlayerUI
        {...props}
        transcriptVisibility={transcriptVisibility}
        state={{ ...state, currentTime: 15, activeSegmentIndex: 1 }}
        getSentenceKey={(segment) => String(segment.index)}
        bookmarkedSentenceKeys={new Set(bookmarked ? ["0"] : [])}
      />
    );
    const { rerender } = render(player("show"));
    expect(row(0)).toContainElement(screen.getByRole("img", { name: "Saved" }));

    rerender(player("mask"));
    expect(screen.queryByRole("img", { name: "Saved" })).toBeNull();

    fireEvent.click(row(0));
    expect(row(0)).toContainElement(screen.getByRole("img", { name: "Saved" }));

    rerender(player("show", false));
    expect(
      screen.queryByRole("img", { name: "Saved" }),
    ).not.toBeInTheDocument();
  });

  it("shows A, B, and AB on one repeat button and starts the range from A", () => {
    const player = (overrides: Partial<AudioPlayerState> = {}) => (
      <ToastProvider>
        <AudioPlayerUI
          {...props}
          state={{ ...state, isPlaying: false, ...overrides }}
        />
      </ToastProvider>
    );
    const { rerender } = render(player());
    const button = (name: string) => screen.getByRole("button", { name });

    expect(button("Loop current subtitle segment")).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Set B point" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Toggle A-B loop" }),
    ).toBeNull();
    expect(button("Set A point")).toHaveTextContent(/^A$/);
    fireEvent.click(button("Set A point"));
    expect(actions.setABStart).toHaveBeenCalledOnce();
    expect(actions.seekTo).not.toHaveBeenCalled();
    expect(actions.play).not.toHaveBeenCalled();

    const pending = { loopMode: "ab", loopStart: 5 } as const;
    rerender(player(pending));
    expect(button("Set B point")).toHaveTextContent(/^B$/);
    expect(button("Set B point")).toHaveAccessibleDescription("A 0:05");
    fireEvent.click(button("Clear A-B points"));
    expect(actions.clearABLoop).toHaveBeenCalledOnce();

    fireEvent.click(button("Set B point"));
    expect(screen.getByText(/Set B at least .* after A/)).toBeVisible();
    expect(actions.setABEnd).not.toHaveBeenCalled();

    rerender(player({ ...pending, currentTime: 8 }));
    fireEvent.click(button("Set B point"));
    expect(actions.setABEnd).toHaveBeenCalledOnce();
    expect(actions.seekTo).toHaveBeenCalledWith(5);
    expect(actions.play).toHaveBeenCalledOnce();

    rerender(player({ ...pending, loopEnd: 8 }));
    const close = button("Close A–B loop");
    expect(close).toHaveTextContent(/^AB$/);
    expect(close).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(close);
    expect(actions.clearABLoop).toHaveBeenCalledTimes(2);

    rerender(player());
    expect(button("Set A point")).toHaveTextContent(/^A$/);
  });

  it("keeps manually revealed rows readable after time passes and sentence navigation", () => {
    vi.useFakeTimers();
    const { rerender } = render(<AudioPlayerUI {...props} />);
    fireEvent.click(row(0));
    act(() => vi.advanceTimersByTime(10_000));
    expect(row(0)).toHaveAttribute("data-audio-segment-visible", "true");
    expect(row(0)).not.toHaveAttribute("role", "button");
    expect(row(0)).not.toHaveAttribute("tabindex");

    fireEvent.click(screen.getByRole("button", { name: "Next sentence" }));
    expect(actions.seekToSegment).toHaveBeenCalledWith(1);
    rerender(
      <AudioPlayerUI
        {...props}
        state={{ ...state, currentTime: 15, activeSegmentIndex: 1 }}
      />,
    );
    expect(row(0)).toHaveAttribute("data-audio-segment-visible", "true");
    expect(row(1)).toHaveAttribute("data-audio-segment-visible", "false");

    fireEvent.click(row(1));
    expect(row(0)).toHaveAttribute("data-audio-segment-visible", "true");
    expect(row(1)).toHaveAttribute("data-audio-segment-visible", "true");

    rerender(
      <AudioPlayerUI
        {...props}
        bundle={{ ...bundle, id: "another-episode" }}
      />,
    );
    expect(row(0)).toHaveAttribute("data-audio-segment-visible", "false");
  });

  it("allows word and nested collocation lookup in revealed rows without changing playback", () => {
    const onWordClick = vi.fn();
    const { rerender } = render(
      <AudioPlayerUI
        {...props}
        state={{ ...state, currentTime: 15, activeSegmentIndex: 1 }}
        getCollocations={() => [
          {
            text: "Take care",
            key_word: "care",
            start_word_idx: 0,
            end_word_idx: 1,
          },
        ]}
        onWordClick={onWordClick}
      />,
    );

    fireEvent.wheel(screen.getByTestId("transcript-scroller"), { deltaY: 100 });
    scrollToIndex.mockClear();
    fireEvent.click(row(0));
    const text = row(0).querySelector<HTMLElement>(
      "[data-audio-segment-text]",
    )!;
    expect(text).not.toHaveClass("pointer-events-none");
    fireEvent.click(text.querySelector('[data-word="listening"]')!);
    const phrase = text.querySelector('[data-collocation="true"]')!;
    fireEvent.click(phrase.firstElementChild || phrase);

    expect(onWordClick).toHaveBeenNthCalledWith(
      1,
      "listening",
      segments[0]!.text,
      undefined,
      0,
    );
    expect(onWordClick).toHaveBeenNthCalledWith(
      2,
      "take care",
      segments[0]!.text,
      "care",
      0,
    );
    expect(actions.seekToSegment).not.toHaveBeenCalled();
    expect(actions.play).not.toHaveBeenCalled();
    rerender(
      <AudioPlayerUI
        {...props}
        state={{ ...state, currentTime: 25, activeSegmentIndex: 2 }}
      />,
    );
    expect(scrollToIndex).not.toHaveBeenCalled();
  });

  it("delegates explicit reveals to the authoritative owner without seeking", () => {
    const onMaskedPeek = vi.fn();
    const { rerender } = render(
      <AudioPlayerUI
        {...props}
        manuallyRevealedSegmentIndexes={new Set()}
        onMaskedPeek={onMaskedPeek}
      />,
    );
    fireEvent.click(row(0));
    expect(onMaskedPeek).toHaveBeenCalledExactlyOnceWith(0, "pointer");
    rerender(
      <AudioPlayerUI
        {...props}
        manuallyRevealedSegmentIndexes={new Set([0])}
        onMaskedPeek={onMaskedPeek}
      />,
    );
    expect(row(0)).toHaveAttribute("data-audio-segment-visible", "true");
    fireEvent.keyDown(row(1), { key: "Enter" });
    expect(onMaskedPeek).toHaveBeenLastCalledWith(1, "keyboard");
    expect(actions.seekToSegment).not.toHaveBeenCalled();
    expect(actions.play).not.toHaveBeenCalled();
  });

  it("restores following through an explicit command even when the playing index is unchanged", () => {
    const controls = React.createRef<AudioTranscriptControls>();
    render(<AudioPlayerUI {...props} transcriptControlsRef={controls} />);
    const scroller = screen.getByTestId("transcript-scroller");
    scroller.tabIndex = 0;
    scroller.focus();
    fireEvent.wheel(scroller, { deltaY: 100 });
    scrollToIndex.mockClear();
    act(() => controls.current?.returnToPlaying());
    expect(scrollToIndex).toHaveBeenCalledWith({
      index: 0,
      align: "center",
      behavior: "auto",
    });
    expect(document.activeElement).toBe(scroller);
    expect(actions.seekTo).not.toHaveBeenCalled();
    expect(actions.seekToSegment).not.toHaveBeenCalled();
  });

  it("lets keyboard users reveal a masked sentence", () => {
    render(<AudioPlayerUI {...props} />);
    row(0).focus();
    fireEvent.keyDown(row(0), { key: "Enter" });
    expect(row(0)).toHaveAttribute("data-audio-segment-visible", "true");
    expect(row(0)).not.toHaveAttribute("role", "button");
  });

  it("keeps following on audio surfaces without the return-to-playing dock", () => {
    const sharedProps = { ...props, showPodcastIntensiveControls: false };
    const { rerender } = render(<AudioPlayerUI {...sharedProps} />);
    scrollToIndex.mockClear();
    fireEvent.wheel(screen.getByTestId("transcript-scroller"), { deltaY: 100 });
    rerender(
      <AudioPlayerUI
        {...sharedProps}
        state={{ ...state, currentTime: 15, activeSegmentIndex: 1 }}
      />,
    );
    expect(scrollToIndex).toHaveBeenCalledWith({
      index: 1,
      align: "center",
      behavior: "auto",
    });
    expect(
      screen.queryByRole("button", { name: "Back to playing sentence" }),
    ).not.toBeInTheDocument();
  });

  it.each([
    { name: "playing a selected sentence", activeIndex: 0, isPlaying: false },
    { name: "replaying the current sentence", activeIndex: 1, isPlaying: true },
    { name: "previous sentence", activeIndex: 2, isPlaying: true },
    { name: "next sentence", activeIndex: 0, isPlaying: true },
  ])(
    "centers the target and resumes following after manual scrolling and $name",
    ({ name, activeIndex, isPlaying }) => {
      const { rerender } = render(
        <AudioPlayerUI
          {...props}
          transcriptVisibility="show"
          state={{ ...state, activeSegmentIndex: activeIndex, isPlaying }}
        />,
      );
      fireEvent.wheel(screen.getByTestId("transcript-scroller"), {
        deltaY: 100,
      });
      scrollToIndex.mockClear();

      if (name === "previous sentence" || name === "next sentence") {
        fireEvent.click(
          screen.getByRole("button", {
            name:
              name === "previous sentence"
                ? "Previous sentence"
                : "Next sentence",
          }),
        );
      } else {
        fireEvent.click(row(1));
      }
      expect(actions.seekToSegment).toHaveBeenCalledExactlyOnceWith(1);
      expect(scrollToIndex).toHaveBeenCalledWith({
        index: 1,
        align: "center",
        behavior: "auto",
      });
      if (!isPlaying || activeIndex === 1) {
        expect(actions.play).toHaveBeenCalledOnce();
      }

      rerender(
        <AudioPlayerUI
          {...props}
          transcriptVisibility="show"
          state={{ ...state, currentTime: 15, activeSegmentIndex: 1 }}
        />,
      );
      scrollToIndex.mockClear();
      rerender(
        <AudioPlayerUI
          {...props}
          transcriptVisibility="show"
          state={{ ...state, currentTime: 25, activeSegmentIndex: 2 }}
        />,
      );
      expect(scrollToIndex).toHaveBeenCalledWith({
        index: 2,
        align: "center",
        behavior: "auto",
      });
    },
  );

  it.each(["wheel", "touch", "keyboard", "scrollbar"])(
    "stops following after %s scrolling and resumes with Back to playing sentence",
    (gesture) => {
      const { rerender } = render(<AudioPlayerUI {...props} />);
      const scroller = screen.getByTestId("transcript-scroller");
      scrollToIndex.mockClear();
      if (gesture === "wheel") fireEvent.wheel(scroller, { deltaY: 100 });
      if (gesture === "touch") fireEvent.touchMove(scroller);
      if (gesture === "keyboard")
        fireEvent.keyDown(scroller, { key: "PageDown" });
      if (gesture === "scrollbar") fireEvent.pointerDown(scroller);

      rerender(
        <AudioPlayerUI
          {...props}
          state={{ ...state, currentTime: 15, activeSegmentIndex: 1 }}
        />,
      );
      expect(scrollToIndex).not.toHaveBeenCalled();
      fireEvent.click(
        screen.getByRole("button", { name: "Back to playing sentence" }),
      );
      expect(scrollToIndex).toHaveBeenCalledWith({
        index: 1,
        align: "center",
        behavior: "auto",
      });
      expect(actions.seekTo).not.toHaveBeenCalled();
      expect(actions.seekToSegment).not.toHaveBeenCalled();

      scrollToIndex.mockClear();
      rerender(
        <AudioPlayerUI
          {...props}
          state={{ ...state, currentTime: 25, activeSegmentIndex: 2 }}
        />,
      );
      expect(scrollToIndex).toHaveBeenCalledWith({
        index: 2,
        align: "center",
        behavior: "auto",
      });
    },
  );
});

describe("Audio progress seeking", () => {
  it("previews a dragged position and seeks once when the handle is released", () => {
    render(<AudioPlayerUI {...props} />);
    const slider = screen.getByRole("slider", { name: "Seek audio" });
    fireEvent.pointerDown(slider, { pointerId: 1 });
    fireEvent.change(slider, { target: { value: "75" } });
    expect(slider).toHaveValue("75");
    expect(actions.seekTo).not.toHaveBeenCalled();
    fireEvent.pointerUp(slider, { pointerId: 1 });
    expect(actions.seekTo).toHaveBeenCalledExactlyOnceWith(75);
  });

  it("retains click/keyboard seeking and cancels abandoned drags", () => {
    render(<AudioPlayerUI {...props} />);
    const slider = screen.getByRole("slider", { name: "Seek audio" });
    fireEvent.change(slider, { target: { value: "30" } });
    expect(actions.seekTo).toHaveBeenCalledExactlyOnceWith(30);
    vi.mocked(actions.seekTo).mockClear();
    fireEvent.pointerDown(slider, { pointerId: 1 });
    fireEvent.change(slider, { target: { value: "90" } });
    fireEvent.pointerCancel(slider, { pointerId: 1 });
    expect(slider).toHaveValue("5");
    expect(actions.seekTo).not.toHaveBeenCalled();
  });
});

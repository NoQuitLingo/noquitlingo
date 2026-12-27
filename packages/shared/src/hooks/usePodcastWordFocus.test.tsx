// @vitest-environment jsdom

import React, { memo } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  PodcastWordFocusContext,
  usePodcastWordFocus,
  usePodcastWordTone,
} from "./usePodcastWordFocus";

const spans = [
  { text_start: 0, text_end: 2, start_ms: 1000, end_ms: 1100 },
  { text_start: 3, text_end: 4, start_ms: 1110, end_ms: 1200 },
  { text_start: 5, text_end: 8, start_ms: 1200, end_ms: 1400 },
];
const rendered = vi.fn();
const Run = memo(function Run({ index }: { index: number }) {
  const tone = usePodcastWordTone(index);
  React.useLayoutEffect(() => {
    rendered(index, tone);
  });
  return <span>{tone} </span>;
});
function Sentence(props: {
  position: number;
  offset: number;
  rate: number;
  readPosition: () => number;
  reduceMotion?: boolean;
  spans?: typeof spans;
}) {
  const focus = usePodcastWordFocus({
    text: "Do I go?",
    start: 1,
    end: 1.5,
    playing: true,
    ...props,
  });
  return (
    <PodcastWordFocusContext.Provider value={focus}>
      <Run index={0} />
      <Run index={1} />
      <Run index={2} />
    </PodcastWordFocusContext.Provider>
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("bridges only tiny gaps, follows offset/rate changes and releases the timer on exit", () => {
  vi.useFakeTimers();
  let clock = 11.05;
  const readPosition = vi.fn(() => clock);
  const props = { position: clock, offset: 10, rate: 1, spans, readPosition };
  const { container, rerender, unmount } = render(<Sentence {...props} />);
  // The short opening word must already be present on the first commit.
  expect(rendered.mock.calls.find(([index]) => index === 0)?.[1]).toBe(
    "spoken",
  );
  expect(container.textContent?.trim()).toBe("spoken quiet quiet");
  rendered.mockClear();
  clock = 11.1;
  act(() => {
    vi.advanceTimersByTime(50);
  });
  expect(container.textContent?.trim()).toBe("quiet quiet quiet");
  clock = 11.11;
  act(() => {
    vi.advanceTimersByTime(16);
  });
  expect(container.textContent?.trim()).toBe("quiet spoken quiet");
  expect(rendered).not.toHaveBeenCalledWith(2, expect.anything());
  rerender(<Sentence {...props} rate={2} />);
  clock = 11.2;
  act(() => {
    vi.advanceTimersByTime(45);
  });
  expect(container.textContent?.trim()).toBe("quiet quiet spoken");
  rerender(<Sentence {...props} offset={10.2} />);
  expect(container.textContent?.trim()).toBe("spoken quiet quiet");
  unmount();
  readPosition.mockClear();
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  expect(readPosition).not.toHaveBeenCalled();
});

it("releases only the last word over 200 ms of media time unless motion is reduced", () => {
  vi.useFakeTimers();
  let clock = 1.35;
  const props = { offset: 0, rate: 1, readPosition: () => clock, spans };
  const { container, rerender } = render(
    <Sentence {...props} position={clock} />,
  );
  const tones = () => container.textContent?.trim();
  expect(tones()).toBe("quiet quiet spoken");
  clock = 1.5;
  act(() => {
    vi.advanceTimersByTime(150);
  });
  expect(tones()).toBe("quiet quiet 0.5");
  act(() => {
    vi.advanceTimersByTime(300);
  });
  expect(tones()).toBe("quiet quiet 0.5");
  clock = 1.6;
  act(() => {
    vi.advanceTimersByTime(100);
  });
  expect(tones()).toBe("quiet quiet quiet");
  clock = 1.5;
  rerender(<Sentence {...props} position={clock} reduceMotion />);
  expect(tones()).toBe("quiet quiet quiet");
});

it("does not run a clock for malformed or removed timing, and clears an invalid playhead", () => {
  const readPosition = vi.fn(() => Number.NaN);
  const props = { position: 1, offset: 0, rate: 1, readPosition };
  const { container, rerender } = render(
    <Sentence {...props} spans={[spans[1], spans[0]]} />,
  );
  expect(readPosition).not.toHaveBeenCalled();
  rerender(<Sentence {...props} spans={spans} />);
  expect(container.textContent?.trim()).toBe("normal normal normal");
  readPosition.mockReturnValue(1.1);
  rerender(<Sentence {...props} position={1.1} spans={spans} />);
  expect(container.textContent?.trim()).toBe("quiet quiet quiet");
  rerender(<Sentence {...props} />);
  expect(container.textContent?.trim()).toBe("normal normal normal");
});

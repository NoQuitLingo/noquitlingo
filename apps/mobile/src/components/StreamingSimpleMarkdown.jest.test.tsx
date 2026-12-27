import React from "react";
import { StyleSheet, Text, processColor } from "react-native";
import { act, render, screen } from "@testing-library/react-native";
import {
  STREAMING_FADE_DURATION_MS,
  STREAMING_FADE_INITIAL_OPACITY,
  STREAMING_REVEAL_INTERVAL_MS,
  STREAMING_TAIL_SETTLE_STEPS,
} from "@noquitlingo/shared";

import { colorTokensByTheme } from "../styles/tokens";
import { StreamingSimpleMarkdown } from "./StreamingSimpleMarkdown";

const getTailColor = (index = -1) => {
  const tails = screen.getAllByTestId("streaming-fade-tail");
  return StyleSheet.flatten(tails.at(index)?.props.style).color as string;
};

const getTailAlpha = (index = -1) => {
  const match = getTailColor(index).match(/,\s*([\d.]+)\)$/);
  if (!match) throw new Error("Expected an rgba streaming tail color");
  return Number(match[1]);
};

const getColorChannels = (color: string) => {
  const processedColor = processColor(color);
  if (typeof processedColor !== "number") {
    throw new Error("Expected a numeric processed color");
  }
  const argb = processedColor >>> 0;
  return [(argb >>> 16) & 255, (argb >>> 8) & 255, argb & 255];
};

const advanceRevealTicks = (count = 1) => {
  for (let tick = 0; tick < count; tick += 1) {
    act(() => {
      jest.advanceTimersByTime(STREAMING_REVEAL_INTERVAL_MS);
    });
  }
};

describe("StreamingSimpleMarkdown", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it("paces a large provider burst in fixed complete-word groups", () => {
    render(
      <StreamingSimpleMarkdown isStreaming revealKey="answer-paced">
        {
          "One two three four five six seven eight nine ten eleven twelve thirteen fourteen "
        }
      </StreamingSimpleMarkdown>,
    );

    expect(screen.getByLabelText("One two three four five six").type).toBe(
      "Text",
    );
    expect(
      screen.queryByLabelText(
        "One two three four five six seven eight nine ten eleven twelve",
      ),
    ).toBeNull();

    act(() => {
      jest.advanceTimersByTime(STREAMING_REVEAL_INTERVAL_MS - 1);
    });
    expect(screen.getByLabelText("One two three four five six")).toBeTruthy();

    advanceRevealTicks();
    expect(
      screen.getByLabelText(
        "One two three four five six seven eight nine ten eleven twelve",
      ),
    ).toBeTruthy();

    advanceRevealTicks();
    expect(
      screen.getByLabelText(
        "One two three four five six seven eight nine ten eleven twelve thirteen fourteen",
      ),
    ).toBeTruthy();
  });

  it("waits for a committed frame before scheduling the next group", () => {
    jest.spyOn(global, "requestAnimationFrame").mockReturnValue(1);

    render(
      <StreamingSimpleMarkdown isStreaming revealKey="answer-commit-gated">
        {"One two three four five six seven eight nine "}
      </StreamingSimpleMarkdown>,
    );

    let timersQueuedBeforeCommit = -1;
    act(() => {
      jest.runOnlyPendingTimers();
      timersQueuedBeforeCommit = jest.getTimerCount();
    });

    expect(timersQueuedBeforeCommit).toBe(0);
    expect(
      screen.getByLabelText("One two three four five six seven eight nine"),
    ).toBeTruthy();
    expect(jest.getTimerCount()).toBe(1);
  });

  it("does not expose a newly arrived SSE burst before the next visual tick", () => {
    const { rerender } = render(
      <StreamingSimpleMarkdown isStreaming revealKey="answer-burst">
        {"First second "}
      </StreamingSimpleMarkdown>,
    );

    rerender(
      <StreamingSimpleMarkdown isStreaming revealKey="answer-burst">
        {"First second third fourth fifth sixth "}
      </StreamingSimpleMarkdown>,
    );

    expect(screen.getByLabelText("First second")).toBeTruthy();
    expect(screen.queryByLabelText("First second third fourth")).toBeNull();

    advanceRevealTicks();
    expect(
      screen.getByLabelText("First second third fourth fifth sixth"),
    ).toBeTruthy();
  });

  it("continuously fades each recent group inside one text flow", () => {
    render(
      <StreamingSimpleMarkdown isStreaming revealKey="answer-fade">
        {"Light words "}
      </StreamingSimpleMarkdown>,
    );

    const flow = screen.getByLabelText("Light words");
    const firstTail = screen.getByTestId("streaming-fade-tail");
    expect(flow.type).toBe("Text");
    expect(firstTail.type).toBe("Text");
    expect(screen.queryByTestId("streaming-word-reveal")).toBeNull();
    expect(getColorChannels(getTailColor())).toEqual(
      getColorChannels(colorTokensByTheme.light.text.primary),
    );
    expect(getTailAlpha()).toBeCloseTo(STREAMING_FADE_INITIAL_OPACITY);
    expect(
      STREAMING_TAIL_SETTLE_STEPS * STREAMING_REVEAL_INTERVAL_MS,
    ).toBeGreaterThan(STREAMING_FADE_DURATION_MS);

    advanceRevealTicks();
    expect(screen.getByTestId("streaming-fade-tail")).toBe(firstTail);
    expect(getTailAlpha()).toBeGreaterThan(STREAMING_FADE_INITIAL_OPACITY);
    expect(getTailAlpha()).toBeLessThan(1);

    advanceRevealTicks(STREAMING_TAIL_SETTLE_STEPS - 1);
    expect(getTailAlpha()).toBeCloseTo(1);

    advanceRevealTicks();
    expect(screen.queryByTestId("streaming-fade-tail")).toBeNull();
    expect(screen.getByLabelText("Light words")).toBeTruthy();
  });

  it("continues the paced drain after the SSE transport completes", () => {
    const answer = "One two three four five six seven eight ";
    const { rerender } = render(
      <StreamingSimpleMarkdown isStreaming revealKey="answer-complete">
        {answer}
      </StreamingSimpleMarkdown>,
    );

    rerender(
      <StreamingSimpleMarkdown isStreaming={false} revealKey="answer-complete">
        {answer}
      </StreamingSimpleMarkdown>,
    );

    expect(screen.getByLabelText("One two three four five six")).toBeTruthy();
    expect(screen.queryByLabelText(answer.trim())).toBeNull();

    advanceRevealTicks();
    expect(screen.getByLabelText(answer.trim())).toBeTruthy();
    expect(screen.getAllByTestId("streaming-fade-tail").length).toBeGreaterThan(
      0,
    );

    advanceRevealTicks(STREAMING_TAIL_SETTLE_STEPS + 1);
    expect(screen.queryByTestId("streaming-fade-tail")).toBeNull();
    expect(screen.getByLabelText(answer.trim())).toBeTruthy();
  });

  it("withholds a partial word and releases it on the paced completion tick", () => {
    const { rerender } = render(
      <StreamingSimpleMarkdown isStreaming revealKey="answer-partial">
        Partial
      </StreamingSimpleMarkdown>,
    );

    expect(screen.queryByText("Partial")).toBeNull();

    rerender(
      <StreamingSimpleMarkdown isStreaming={false} revealKey="answer-partial">
        Partial
      </StreamingSimpleMarkdown>,
    );
    expect(screen.queryByText("Partial")).toBeNull();

    advanceRevealTicks();
    expect(screen.getByLabelText("Partial")).toBeTruthy();
    expect(getTailAlpha()).toBeCloseTo(STREAMING_FADE_INITIAL_OPACITY);
  });

  it("paces a live response that completed before the first render", () => {
    const answer = "One two three four five six seven";
    render(
      <StreamingSimpleMarkdown
        isStreaming={false}
        paceOnMount
        revealKey="burst"
      >
        {answer}
      </StreamingSimpleMarkdown>,
    );
    expect(screen.queryByLabelText(answer)).toBeNull();
    expect(screen.getByLabelText("One two three four five six")).toBeTruthy();
    advanceRevealTicks();
    expect(screen.getByLabelText(answer)).toBeTruthy();
  });

  it("renders already completed content immediately", () => {
    render(
      <StreamingSimpleMarkdown isStreaming={false} revealKey="cached-answer">
        {"Already complete"}
      </StreamingSimpleMarkdown>,
    );

    expect(screen.getByLabelText("Already complete")).toBeTruthy();
    expect(screen.queryByTestId("streaming-fade-tail")).toBeNull();
  });

  it("preserves Markdown formatting in paced groups", () => {
    render(
      <StreamingSimpleMarkdown isStreaming revealKey="answer-formatting">
        {"**Clear meaning** "}
      </StreamingSimpleMarkdown>,
    );

    const formattedTails = screen
      .getAllByTestId("streaming-fade-tail")
      .filter((node) => StyleSheet.flatten(node.props.style).fontWeight);
    expect(formattedTails.map((tail) => tail.props.children).join("")).toBe(
      "Clear meaning",
    );
    formattedTails.forEach((tail, index) => {
      expect(StyleSheet.flatten(tail.props.style)).toMatchObject({
        fontWeight: "bold",
      });
      expect(getTailAlpha(index)).toBeCloseTo(STREAMING_FADE_INITIAL_OPACITY);
    });
  });

  it("preserves the configured text color during the fade", () => {
    render(
      <StreamingSimpleMarkdown
        isStreaming
        revealKey="answer-secondary-color"
        style={{ color: colorTokensByTheme.light.text.secondary }}
      >
        {"Secondary answer "}
      </StreamingSimpleMarkdown>,
    );

    expect(getColorChannels(getTailColor())).toEqual(
      getColorChannels(colorTokensByTheme.light.text.secondary),
    );
    expect(getTailAlpha()).toBeCloseTo(STREAMING_FADE_INITIAL_OPACITY);
  });

  it("starts a fresh paced stream when the lookup key changes", () => {
    const { rerender } = render(
      <StreamingSimpleMarkdown isStreaming revealKey="lookup-1">
        {"Original answer "}
      </StreamingSimpleMarkdown>,
    );
    const originalTail = screen.getByTestId("streaming-fade-tail");

    rerender(
      <StreamingSimpleMarkdown isStreaming revealKey="lookup-2">
        {"Replacement answer "}
      </StreamingSimpleMarkdown>,
    );

    const replacementTail = screen.getByTestId("streaming-fade-tail");
    expect(replacementTail).not.toBe(originalTail);
    expect(replacementTail.props.children).toBe("Replacement answer ");
    expect(getTailAlpha()).toBeCloseTo(STREAMING_FADE_INITIAL_OPACITY);
  });
});

// @vitest-environment jsdom

import React from "react";
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  STREAMING_FADE_DURATION_MS,
  STREAMING_FADE_INITIAL_OPACITY,
  STREAMING_REVEAL_INTERVAL_MS,
  STREAMING_TAIL_SETTLE_STEPS,
} from "@noquitlingo/shared";

import { StreamingMarkdown } from "./StreamingMarkdown";

function advanceRevealTicks(count = 1) {
  for (let tick = 0; tick < count; tick += 1) {
    act(() => {
      vi.advanceTimersByTime(STREAMING_REVEAL_INTERVAL_MS);
    });
  }
}

describe("StreamingMarkdown", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("paces complete-word groups and preserves prior inline nodes", () => {
    const { container } = render(
      <StreamingMarkdown isStreaming revealKey="answer-paced">
        {"One two three four five six seven "}
      </StreamingMarkdown>,
    );

    expect(container.textContent).toBe("One two three four five six");
    const firstTail = container.querySelector(
      ".streaming-word-reveal",
    ) as HTMLElement;
    expect(firstTail.textContent).toBe("One two three four five six");
    expect(firstTail.style.getPropertyValue("--streaming-fade-duration")).toBe(
      `${STREAMING_FADE_DURATION_MS}ms`,
    );
    expect(
      firstTail.style.getPropertyValue("--streaming-fade-initial-opacity"),
    ).toBe(String(STREAMING_FADE_INITIAL_OPACITY));

    act(() => {
      vi.advanceTimersByTime(STREAMING_REVEAL_INTERVAL_MS - 1);
    });
    expect(container.textContent).toBe("One two three four five six");

    advanceRevealTicks();
    expect(container.textContent).toBe("One two three four five six seven");
    expect(container.querySelectorAll(".streaming-word-reveal")).toHaveLength(
      2,
    );
    expect(container.querySelector(".streaming-word-reveal")).toBe(firstTail);
  });

  it("does not expose a newly arrived SSE burst before a visual tick", () => {
    const { container, rerender } = render(
      <StreamingMarkdown isStreaming revealKey="answer-burst">
        {"First second "}
      </StreamingMarkdown>,
    );

    rerender(
      <StreamingMarkdown isStreaming revealKey="answer-burst">
        {"First second third fourth fifth sixth "}
      </StreamingMarkdown>,
    );

    expect(container.textContent).toBe("First second");
    advanceRevealTicks();
    expect(container.textContent).toBe("First second third fourth fifth sixth");
  });

  it("releases a final partial word on the paced completion tick", () => {
    const { container, rerender } = render(
      <StreamingMarkdown isStreaming revealKey="answer-final">
        Final
      </StreamingMarkdown>,
    );
    expect(container.textContent).toBe("");

    rerender(
      <StreamingMarkdown isStreaming={false} revealKey="answer-final">
        Final
      </StreamingMarkdown>,
    );
    expect(container.textContent).toBe("");

    advanceRevealTicks();
    expect(container.textContent).toBe("Final");
    expect(container.querySelector(".streaming-word-reveal")).not.toBeNull();
  });

  it("renders an initially completed response immediately", () => {
    const { container } = render(
      <StreamingMarkdown isStreaming={false} revealKey="cached-answer">
        Already complete
      </StreamingMarkdown>,
    );

    expect(container.textContent).toBe("Already complete");
    expect(container.querySelector(".streaming-word-reveal")).toBeNull();
  });

  it("preserves Markdown formatting in the inline fade flow", () => {
    const { container } = render(
      <StreamingMarkdown isStreaming revealKey="answer-formatting">
        {"This is **clear**. "}
      </StreamingMarkdown>,
    );

    expect(container.querySelector("strong")?.textContent).toBe("clear");
    expect(
      container.querySelector("strong .streaming-word-reveal"),
    ).not.toBeNull();
  });

  it("removes settled fade wrappers without changing visible text", () => {
    const { container } = render(
      <StreamingMarkdown isStreaming revealKey="answer-settled">
        {"Light words "}
      </StreamingMarkdown>,
    );

    expect(container.querySelector(".streaming-word-reveal")).not.toBeNull();
    advanceRevealTicks(STREAMING_TAIL_SETTLE_STEPS + 1);
    expect(container.textContent).toBe("Light words");
    expect(container.querySelector(".streaming-word-reveal")).toBeNull();
  });

  it("starts a fresh visual stream when the lookup key changes", () => {
    const { container, rerender } = render(
      <StreamingMarkdown isStreaming revealKey="lookup-1">
        {"Original answer "}
      </StreamingMarkdown>,
    );
    const originalTail = container.querySelector(".streaming-word-reveal");

    rerender(
      <StreamingMarkdown isStreaming revealKey="lookup-2">
        {"Replacement answer "}
      </StreamingMarkdown>,
    );

    const replacementTail = container.querySelector(".streaming-word-reveal");
    expect(container.textContent).toBe("Replacement answer");
    expect(replacementTail).not.toBe(originalTail);
  });
});

// @vitest-environment jsdom

import React from "react";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { StreamingMarkdown } from "./StreamingMarkdown";

describe("StreamingMarkdown", () => {
  it("reveals complete words and preserves prior nodes when text is appended", () => {
    const { container, rerender } = render(
      <StreamingMarkdown isStreaming revealKey="answer-1">
        {"The word under"}
      </StreamingMarkdown>,
    );

    expect(container.textContent).toBe("The word");
    expect(container.querySelectorAll(".streaming-word-reveal")).toHaveLength(
      2,
    );
    const originalWords = Array.from(
      container.querySelectorAll(".streaming-word-reveal"),
    );

    rerender(
      <StreamingMarkdown isStreaming revealKey="answer-1">
        {"The word understand "}
      </StreamingMarkdown>,
    );

    const animated = Array.from(
      container.querySelectorAll(".streaming-word-reveal"),
    );
    expect(container.textContent).toBe("The word understand");
    expect(animated).toHaveLength(3);
    expect(animated[0]).toBe(originalWords[0]);
    expect(animated[1]).toBe(originalWords[1]);
    expect(animated[2].textContent).toBe("understand");
  });

  it("releases the final word when the stream completes", () => {
    const { container, rerender } = render(
      <StreamingMarkdown isStreaming revealKey="answer-2">
        Final
      </StreamingMarkdown>,
    );
    expect(container.textContent).toBe("");

    rerender(
      <StreamingMarkdown isStreaming={false} revealKey="answer-2">
        Final
      </StreamingMarkdown>,
    );
    expect(container.textContent).toBe("Final");
    expect(container.querySelector(".streaming-word-reveal")).not.toBeNull();
  });

  it("preserves Markdown formatting around animated words", () => {
    const { container } = render(
      <StreamingMarkdown isStreaming={false} revealKey="answer-3">
        This is **clear**.
      </StreamingMarkdown>,
    );

    expect(container.querySelector("strong")?.textContent).toBe("clear");
    expect(
      container.querySelector("strong .streaming-word-reveal"),
    ).not.toBeNull();
  });
});

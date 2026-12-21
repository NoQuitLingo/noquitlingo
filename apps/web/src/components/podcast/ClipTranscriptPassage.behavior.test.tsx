import { createRef } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ClipTranscriptPassage } from "./ClipTranscriptPassage";

it("reveals the current span, follows seeks in the saved audio, and yields to scrolling", () => {
  const audio = { current: document.createElement("audio") };
  const viewport = createRef<HTMLDivElement>();
  const timedSpans = [
    { text_start: 2, text_end: 6, start_ms: 0, end_ms: 500 },
    { text_start: 7, text_end: 11, start_ms: 2600, end_ms: 3400 },
  ];
  const view = (visible: boolean, timed: boolean) => (
    <div ref={viewport}>
      {visible && (
        <p>
          <ClipTranscriptPassage
            text="🐦 Turn left."
            timedSpans={timed ? timedSpans : undefined}
            audio={audio}
            viewport={viewport}
          />
        </p>
      )}
    </div>
  );
  const { rerender, container } = render(view(false, true));
  const bounds = (top: number, height: number) =>
    new DOMRect(0, top, 200, height);
  vi.spyOn(viewport.current!, "getBoundingClientRect").mockReturnValue(
    bounds(0, 100),
  );
  const rect = vi
    .spyOn(HTMLSpanElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      return bounds(
        (this.textContent === "left" ? 160 : 22) - viewport.current!.scrollTop,
        20,
      );
    });
  const active = () =>
    container.querySelector("[data-active-transcript-span]")?.textContent;
  try {
    audio.current.currentTime = 3;
    rerender(view(true, true));
    expect(active()).toBe("left");
    expect(viewport.current?.scrollTop).toBe(80);
    expect(container.querySelector("p")?.textContent).toBe("🐦 Turn left.");

    viewport.current!.scrollTop = 80;
    fireEvent.wheel(viewport.current!);
    audio.current.playbackRate = 0.8;
    audio.current.currentTime = 0.2;
    fireEvent.seeked(audio.current);
    expect(active()).toBe("Turn");
    expect(screen.getByText("left")).toHaveClass("text-text-muted");
    expect(viewport.current?.scrollTop).toBe(80);
    audio.current.currentTime = 0.8;
    fireEvent.timeUpdate(audio.current);
    expect(active()).toBeUndefined();
    expect(screen.getByText("Turn")).not.toHaveClass("text-text-muted");
    expect(screen.getByText("left")).toHaveClass("text-text-muted");
    audio.current.currentTime = 3.4;
    fireEvent.timeUpdate(audio.current);
    expect(screen.getByText("left")).not.toHaveClass("text-text-muted");

    rerender(view(false, true));
    rerender(view(true, false));
    expect(screen.getByText("🐦 Turn left.")).toBeVisible();
    expect(active()).toBeUndefined();
  } finally {
    rect.mockRestore();
  }
});

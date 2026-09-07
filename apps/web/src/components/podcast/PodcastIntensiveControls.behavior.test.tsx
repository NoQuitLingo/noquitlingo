/** @vitest-environment jsdom */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  PodcastIntensiveHeader,
  PodcastReplayNotice,
  PodcastTranscriptVisibilityControl,
} from "./PodcastIntensiveControls";

afterEach(cleanup);

describe("PodcastIntensiveHeader", () => {
  it("renders an opaque Session Tools panel wired to persisted preferences", () => {
    const onSetReplayEnabled = vi.fn();
    const onSetReplayCount = vi.fn();
    const onSetRevealContextOnFinalReplay = vi.fn();
    const onAdjustSubtitleOffset = vi.fn();
    const onResetSubtitleOffset = vi.fn();
    const onSetKeymapMode = vi.fn();
    const onTranscriptVisibilityChange = vi.fn();

    render(
      <PodcastIntensiveHeader
        title="Why spoken English feels fast"
        feedTitle="Clear Speech Lab"
        menuOpen
        transcriptVisibility="mask"
        onBack={vi.fn()}
        onToggleMenu={vi.fn()}
        onTranscriptVisibilityChange={onTranscriptVisibilityChange}
        replayEnabled
        replayCount={2}
        revealContextOnFinalReplay
        subtitleOffsetLabel="0.00s"
        keymapMode="standard"
        onSetReplayEnabled={onSetReplayEnabled}
        onSetReplayCount={onSetReplayCount}
        onSetRevealContextOnFinalReplay={onSetRevealContextOnFinalReplay}
        onAdjustSubtitleOffset={onAdjustSubtitleOffset}
        onResetSubtitleOffset={onResetSubtitleOffset}
        onSetKeymapMode={onSetKeymapMode}
      />,
    );

    const visibilityControl = screen.getByRole("button", {
      name: "Show transcript",
    });
    expect(visibilityControl).toHaveAttribute("title", "Show transcript");
    fireEvent.click(visibilityControl);
    expect(onTranscriptVisibilityChange).toHaveBeenCalledWith("show");

    const panel = screen.getByRole("menu", { name: "Session tools" });
    expect(panel).toHaveClass("bg-surface-card");
    expect(panel.className).not.toContain("bg-transparent");

    fireEvent.click(screen.getByRole("switch", { name: "Replay after Mark" }));
    fireEvent.click(screen.getByRole("button", { name: "×3" }));
    fireEvent.click(
      screen.getByRole("switch", {
        name: "Reveal context on final replay",
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Decrease subtitle offset" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Reset subtitle offset" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Vim" }));

    expect(onSetReplayEnabled).toHaveBeenCalledWith(false);
    expect(onSetReplayCount).toHaveBeenCalledWith(3);
    expect(onSetRevealContextOnFinalReplay).toHaveBeenCalledWith(false);
    expect(onAdjustSubtitleOffset).toHaveBeenCalledWith(-0.25);
    expect(onResetSubtitleOffset).toHaveBeenCalledTimes(1);
    expect(onSetKeymapMode).toHaveBeenCalledWith("vim");
  });
});

describe("Podcast transcript controls", () => {
  it("labels the single visibility control with the next action", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(
      <PodcastTranscriptVisibilityControl value="mask" onChange={onChange} />,
    );

    const showButton = screen.getByRole("button", {
      name: "Show transcript",
    });
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(showButton).toHaveAttribute("title", "Show transcript");
    expect(showButton).toHaveTextContent(/^Show$/);
    expect(showButton).toHaveClass("h-9");

    await user.click(showButton);
    expect(onChange).toHaveBeenLastCalledWith("show");

    rerender(
      <PodcastTranscriptVisibilityControl value="show" onChange={onChange} />,
    );

    const maskButton = screen.getByRole("button", {
      name: "Mask transcript",
    });
    expect(maskButton).toHaveAttribute("title", "Mask transcript");
    expect(maskButton).toHaveTextContent(/^Mask$/);

    await user.click(maskButton);
    expect(onChange).toHaveBeenLastCalledWith("mask");
  });

  it("announces context only on the replay that actually reveals it", () => {
    const { rerender } = render(
      <PodcastReplayNotice
        notice={null}
        replayStatus={{
          round: 1,
          total: 2,
          startTime: 10,
          endTime: 16,
        }}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Replay 1 of 2");
    expect(screen.getByRole("status")).not.toHaveTextContent(
      "context revealed",
    );

    rerender(
      <PodcastReplayNotice
        notice={null}
        replayStatus={{
          round: 2,
          total: 2,
          startTime: 10,
          endTime: 16,
          contextRevealed: true,
        }}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Replay 2 of 2 · context revealed",
    );
  });
});

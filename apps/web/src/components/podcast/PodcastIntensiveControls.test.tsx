/** @vitest-environment jsdom */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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

    const visibilityControl = screen.getByRole("group", {
      name: "Transcript visibility",
    });
    expect(visibilityControl).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /show/i }));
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
    fireEvent.click(screen.getByRole("button", { name: "vim" }));

    expect(onSetReplayEnabled).toHaveBeenCalledWith(false);
    expect(onSetReplayCount).toHaveBeenCalledWith(3);
    expect(onSetRevealContextOnFinalReplay).toHaveBeenCalledWith(false);
    expect(onAdjustSubtitleOffset).toHaveBeenCalledWith(-0.25);
    expect(onResetSubtitleOffset).toHaveBeenCalledTimes(1);
    expect(onSetKeymapMode).toHaveBeenCalledWith("vim");
  });
});

describe("Podcast transcript controls", () => {
  it("offers only Show and Mask visibility choices", () => {
    const onChange = vi.fn();
    render(
      <PodcastTranscriptVisibilityControl value="mask" onChange={onChange} />,
    );

    expect(screen.getAllByRole("button")).toHaveLength(2);
    expect(screen.getByRole("button", { name: /mask/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    fireEvent.click(screen.getByRole("button", { name: /show/i }));
    expect(onChange).toHaveBeenCalledWith("show");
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

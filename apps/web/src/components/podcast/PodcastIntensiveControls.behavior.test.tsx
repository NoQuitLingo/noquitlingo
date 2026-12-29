/** @vitest-environment jsdom */

import "@testing-library/jest-dom/vitest";
import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  PodcastIntensiveHeader,
  PodcastTranscriptVisibilityControl,
} from "./PodcastIntensiveControls";

afterEach(cleanup);

describe("PodcastIntensiveHeader", () => {
  it("keeps the Podcast back label by default and accepts a chapter label", () => {
    const onBack = vi.fn();
    const onChapters = vi.fn();
    const props = {
      title: "Chapter 1",
      feedTitle: "Huckleberry Finn",
      menuOpen: false,
      transcriptVisibility: "mask" as const,
      onBack,
      onToggleMenu: vi.fn(),
      onCloseMenu: vi.fn(),
      onOpenShortcutMap: vi.fn(),
      onTranscriptVisibilityChange: vi.fn(),
      replayEnabled: true,
      replayCount: 2,
      revealContextOnFinalReplay: true,
      subtitleOffsetLabel: "0.00s",
      keymapMode: "standard" as const,
      onSetReplayEnabled: vi.fn(),
      onSetReplayCount: vi.fn(),
      onSetRevealContextOnFinalReplay: vi.fn(),
      onAdjustSubtitleOffset: vi.fn(),
      onResetSubtitleOffset: vi.fn(),
      onSetKeymapMode: vi.fn(),
    };
    const view = render(<PodcastIntensiveHeader {...props} />);
    expect(
      screen.getByRole("button", { name: "Back to episode" }),
    ).toBeVisible();
    view.rerender(
      <PodcastIntensiveHeader
        {...props}
        backLabel="Back to listening"
        navigationActions={<button onClick={onChapters}>Chapters</button>}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Back to listening" }));
    expect(onBack).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Chapters" }));
    expect(onChapters).toHaveBeenCalledOnce();
    expect(
      screen.queryByRole("button", { name: "Back to episode" }),
    ).not.toBeInTheDocument();
  });

  it("renders an opaque Session Tools panel wired to persisted preferences", () => {
    const onSetReplayEnabled = vi.fn();
    const onSetReplayCount = vi.fn();
    const onSetRevealContextOnFinalReplay = vi.fn();
    const onAdjustSubtitleOffset = vi.fn();
    const onResetSubtitleOffset = vi.fn();
    const onSetKeymapMode = vi.fn();
    const onAlignSubtitles = vi.fn();
    const onTranscriptVisibilityChange = vi.fn();

    render(
      <PodcastIntensiveHeader
        title="Why spoken English feels fast"
        feedTitle="Clear Speech Lab"
        menuOpen
        transcriptVisibility="mask"
        onBack={vi.fn()}
        onToggleMenu={vi.fn()}
        onCloseMenu={vi.fn()}
        onOpenShortcutMap={vi.fn()}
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
        onAlignSubtitles={onAlignSubtitles}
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
    expect(screen.queryByText("Saved")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Mark behavior is saved to Settings."),
    ).not.toBeInTheDocument();
    for (const description of [
      "Rewind the current window and play the selected total.",
      "Unmask only subtitles overlapping the replay window. Revealed ranges stay open until Show → Mask resets them.",
      "Adjust by 0.25s.",
    ]) {
      expect(screen.queryByText(description)).not.toBeInTheDocument();
    }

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
    fireEvent.click(screen.getByRole("button", { name: "Align subtitles" }));
    expect(onAlignSubtitles).toHaveBeenCalledOnce();
    expect(
      screen.getByRole("button", { name: "Align subtitles" }),
    ).toHaveAttribute("title", "Align subtitles");
  });

  it("dismisses Session Tools on outside interaction and restores focus on Escape", async () => {
    const user = userEvent.setup();
    function Fixture() {
      const [menuOpen, setMenuOpen] = useState(true);
      return (
        <>
          <PodcastIntensiveHeader
            title="Why spoken English feels fast"
            feedTitle="Clear Speech Lab"
            menuOpen={menuOpen}
            transcriptVisibility="mask"
            onBack={vi.fn()}
            onToggleMenu={() => setMenuOpen((open) => !open)}
            onCloseMenu={() => setMenuOpen(false)}
            onOpenShortcutMap={vi.fn()}
            onTranscriptVisibilityChange={vi.fn()}
            replayEnabled
            replayCount={2}
            revealContextOnFinalReplay
            subtitleOffsetLabel="0.00s"
            keymapMode="standard"
            onSetReplayEnabled={vi.fn()}
            onSetReplayCount={vi.fn()}
            onSetRevealContextOnFinalReplay={vi.fn()}
            onAdjustSubtitleOffset={vi.fn()}
            onResetSubtitleOffset={vi.fn()}
            onSetKeymapMode={vi.fn()}
          />
          <button type="button">Outside control</button>
        </>
      );
    }

    render(<Fixture />);
    expect(screen.getByRole("menu", { name: "Session tools" })).toBeVisible();

    const outside = screen.getByRole("button", { name: "Outside control" });
    fireEvent.pointerDown(outside);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    const trigger = screen.getByRole("button", { name: "Session tools" });
    await user.click(trigger);
    screen.getByRole("button", { name: "Reset subtitle offset" }).focus();
    await user.keyboard("{Escape}");
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    await user.click(trigger);
    screen.getByRole("button", { name: "Vim" }).focus();
    await user.tab();
    expect(outside).toHaveFocus();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("opens the shortcut map from Session Tools and labels shortcut controls", () => {
    const onOpenShortcutMap = vi.fn();

    render(
      <PodcastIntensiveHeader
        title="Why spoken English feels fast"
        feedTitle="Clear Speech Lab"
        menuOpen
        transcriptVisibility="mask"
        onBack={vi.fn()}
        onToggleMenu={vi.fn()}
        onCloseMenu={vi.fn()}
        onOpenShortcutMap={onOpenShortcutMap}
        onTranscriptVisibilityChange={vi.fn()}
        replayEnabled
        replayCount={2}
        revealContextOnFinalReplay
        subtitleOffsetLabel="0.00s"
        keymapMode="standard"
        onSetReplayEnabled={vi.fn()}
        onSetReplayCount={vi.fn()}
        onSetRevealContextOnFinalReplay={vi.fn()}
        onAdjustSubtitleOffset={vi.fn()}
        onResetSubtitleOffset={vi.fn()}
        onSetKeymapMode={vi.fn()}
      />,
    );

    const shortcutMap = screen.getByRole("button", {
      name: "Shortcut map",
    });
    expect(shortcutMap).toHaveAttribute("title", "Shortcut map (shortcut: ?)");
    expect(
      screen.getByRole("button", { name: "Decrease subtitle offset" }),
    ).toHaveAttribute("title", "Decrease subtitle offset (shortcut: [)");
    expect(
      screen.getByRole("button", { name: "Reset subtitle offset" }),
    ).toHaveAttribute("title", "Reset subtitle offset (shortcut: \\)");
    expect(
      screen.getByRole("button", { name: "Increase subtitle offset" }),
    ).toHaveAttribute("title", "Increase subtitle offset (shortcut: ])");

    fireEvent.click(shortcutMap);
    expect(onOpenShortcutMap).toHaveBeenCalledOnce();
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
});

/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import PlayerToolbar from "./PlayerToolbar";

const baseProps = {
  sourceType: "podcast",
  focusListening: true,
  onSetFocusListening: vi.fn(),
  subtitleOffsetLabel: "+0.0s",
  subtitleOffsetStepSeconds: 0.5,
  onAdjustSubtitleOffset: vi.fn(),
  onResetSubtitleOffset: vi.fn(),
  showSessionSettings: false,
  onToggleSessionSettings: vi.fn(),
  showHotkeyHelp: false,
  onToggleHotkeyHelp: vi.fn(),
  keymapMode: "standard" as const,
  onSetKeymapMode: vi.fn(),
  focusReplayNotice: null,
  collocationDifficultySwitch: <div>Collocations</div>,
};

afterEach(() => {
  cleanup();
});

describe("PlayerToolbar", () => {
  it("keeps the top controls lightweight without wrapper headings or subtitle reset", () => {
    render(<PlayerToolbar {...baseProps} />);

    expect(screen.queryByText("Learning Mode")).toBeNull();
    expect(screen.queryByText("Subtitle")).toBeNull();
    expect(screen.queryByText("Session")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Reset subtitle offset" }),
    ).toBeNull();
    expect(screen.queryByTitle("Shift subtitles earlier ([)")).toBeNull();
    expect(screen.queryByTitle("Shift subtitles later (])")).toBeNull();
  });

  it("moves subtitle offset controls into expanded session controls", () => {
    render(<PlayerToolbar {...baseProps} showSessionSettings />);

    expect(screen.getByTestId("session-controls-panel")).toHaveClass("divide-x");
    expect(screen.getByTitle("Shift subtitles earlier ([)")).toBeVisible();
    expect(screen.getByTitle("Shift subtitles later (])")).toBeVisible();
    expect(screen.getByTitle("Subtitle timing offset")).toHaveTextContent("+0.0s");
  });

  it("uses explicit focus-visible styling for mode buttons", () => {
    render(<PlayerToolbar {...baseProps} />);

    expect(screen.getByTitle("Keep transcript visible")).toHaveClass(
      "focus:outline-none",
    );
    expect(screen.getByTitle("Keep transcript visible")).toHaveClass(
      "focus-visible:ring-2",
    );
  });
});

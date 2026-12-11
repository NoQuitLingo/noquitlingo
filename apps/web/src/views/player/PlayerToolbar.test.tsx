/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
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
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("PlayerToolbar", () => {
  it("keeps every desktop listening control on the Focus/Intensive row", () => {
    render(<PlayerToolbar {...baseProps} />);

    const desktopRow = screen.getByTestId("desktop-listening-controls");
    const centeredControls = within(desktopRow).getByRole("toolbar", {
      name: "Listening controls",
    });
    expect(desktopRow).toHaveClass("sm:block");
    expect(centeredControls.parentElement).toHaveClass("overflow-x-auto");
    expect(centeredControls).toHaveClass(
      "w-max",
      "min-w-full",
      "justify-center",
    );
    expect(centeredControls).not.toHaveClass("flex-wrap");
    expect(
      within(desktopRow).getByTitle("Keep transcript visible"),
    ).toBeTruthy();
    expect(
      within(desktopRow).getByTitle("Shift subtitles earlier ([)"),
    ).toBeTruthy();
    expect(within(desktopRow).getByTitle("Keyboard help")).toBeTruthy();
    expect(
      within(desktopRow).getByTitle("Use standard shortcuts"),
    ).toBeTruthy();
    expect(within(desktopRow).queryByText("Collocations")).toBeNull();
    expect(
      screen.queryByTitle("Show additional listening controls"),
    ).toBeNull();
    expect(screen.queryByTestId("session-controls-panel")).toBeNull();
    expect(screen.queryByText("Learning Mode")).toBeNull();
    expect(screen.queryByText("Subtitle")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Reset subtitle offset" }),
    ).toBeNull();
  });

  it("retains the compact mobile toggle and conditional panel", () => {
    render(<PlayerToolbar {...baseProps} showSessionSettings />);

    const toggle = screen.getByRole("button", { name: "Session controls" });
    const mobileRow = screen.getByTestId("mobile-listening-controls");
    const panel = screen.getByTestId("session-controls-panel");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(mobileRow).toHaveClass(
      "sm:hidden",
      "grid-cols-[2rem_minmax(0,1fr)_2rem]",
    );
    expect(
      within(mobileRow).getByRole("group", { name: "Listening mode" }),
    ).toBeTruthy();
    expect(panel).toHaveClass("sm:hidden", "border-t");
    expect(
      within(panel).getByTitle("Shift subtitles earlier ([)"),
    ).toBeTruthy();
    expect(within(panel).getByTitle("Shift subtitles later (])")).toBeTruthy();
    expect(
      within(panel).getByTitle("Subtitle timing offset"),
    ).toHaveTextContent("+0.0s");
    expect(within(panel).getByTitle("Keyboard help")).toBeTruthy();
  });

  it("preserves offset controls for audiobook sources", () => {
    render(
      <PlayerToolbar
        {...baseProps}
        sourceType="audiobook"
        showSessionSettings
      />,
    );

    const desktopRow = screen.getByTestId("desktop-listening-controls");
    const mobilePanel = screen.getByTestId("session-controls-panel");
    expect(
      within(desktopRow).getByTitle("Shift subtitles earlier ([)"),
    ).toBeTruthy();
    expect(within(desktopRow).queryByText("Collocations")).toBeNull();
    expect(within(desktopRow).queryByTitle("Keyboard help")).toBeNull();
    expect(
      within(mobilePanel).getByTitle("Shift subtitles later (])"),
    ).toBeTruthy();
    expect(within(mobilePanel).queryByTitle("Keyboard help")).toBeNull();
  });

  it("keeps handlers and focus-visible styling intact", () => {
    render(<PlayerToolbar {...baseProps} />);

    const desktopRow = screen.getByTestId("desktop-listening-controls");
    const intensive = within(desktopRow).getByTitle("Keep transcript visible");
    const earlier = within(desktopRow).getByTitle(
      "Shift subtitles earlier ([)",
    );
    expect(intensive).toHaveClass("focus:outline-none", "focus-visible:ring-2");

    fireEvent.click(intensive);
    fireEvent.click(earlier);
    expect(baseProps.onSetFocusListening).toHaveBeenCalledWith(false);
    expect(baseProps.onAdjustSubtitleOffset).toHaveBeenCalledWith(-0.5);
  });
});

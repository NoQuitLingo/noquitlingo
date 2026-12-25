import { describe, expect, it } from "vitest";
import {
  getDesktopLookupTriggerStyle,
  READING_LOOKUP_DESKTOP_PANEL_TOP_CLASS,
} from "./desktopInsets";

describe("desktop lookup insets", () => {
  it("uses the shared Electron titlebar-aware top inset for the desktop panel", () => {
    expect(READING_LOOKUP_DESKTOP_PANEL_TOP_CLASS).toBe(
      "top-[calc(var(--noquitlingo-titlebar-height,0px)+0.75rem)]",
    );
  });

  it("centers the desktop trigger within the viewport below the Electron titlebar", () => {
    expect(getDesktopLookupTriggerStyle()).toEqual({
      top: "calc(50% + (var(--noquitlingo-titlebar-height, 0px) / 2))",
    });
  });
});

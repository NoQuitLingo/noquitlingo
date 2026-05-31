import { afterEach, describe, expect, it, vi } from "vitest";

import { shouldShowDesignSystemSettingsRow } from "./DesignSystemSettingsRowVisibility";

const originalStorybookFlag = process.env.EXPO_PUBLIC_STORYBOOK_ENABLED;

afterEach(() => {
  vi.unstubAllGlobals();
  process.env.EXPO_PUBLIC_STORYBOOK_ENABLED = originalStorybookFlag;
});

describe("DesignSystemSettingsRow visibility", () => {
  it("shows only in dev when native Storybook is explicitly enabled", () => {
    vi.stubGlobal("__DEV__", true);
    process.env.EXPO_PUBLIC_STORYBOOK_ENABLED = "true";

    expect(shouldShowDesignSystemSettingsRow()).toBe(true);
  });

  it("hides when the public Storybook flag is absent", () => {
    vi.stubGlobal("__DEV__", true);
    delete process.env.EXPO_PUBLIC_STORYBOOK_ENABLED;

    expect(shouldShowDesignSystemSettingsRow()).toBe(false);
  });

  it("hides outside dev even when the public Storybook flag is set", () => {
    vi.stubGlobal("__DEV__", false);
    process.env.EXPO_PUBLIC_STORYBOOK_ENABLED = "true";

    expect(shouldShowDesignSystemSettingsRow()).toBe(false);
  });
});

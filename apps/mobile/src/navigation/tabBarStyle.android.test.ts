import { describe, expect, it, vi } from "vitest";

vi.mock("./androidTabTrial", () => ({ USE_ANDROID_GLASS_TABS: true }));

import {
  getFloatingTabBarInset,
  getPlayerBarBottomOffset,
} from "./tabBarStyle.android";

describe("Android floating bar clearance", () => {
  it.each([
    [0, 64, 76],
    [16, 72, 84],
  ])(
    "keeps the %i-point system gap outside the compact bar",
    (bottomInset, barTop, playerBottom) => {
      expect(getFloatingTabBarInset(bottomInset)).toBe(barTop);
      expect(getPlayerBarBottomOffset(bottomInset, true)).toBe(playerBottom);
    },
  );
});

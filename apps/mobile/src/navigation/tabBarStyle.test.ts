import { describe, expect, it } from "vitest";
import {
  createFloatingTabBarOptions,
  getFloatingTabBarInset,
  getPlayerBarBottomOffset,
} from "./tabBarStyle";
import { colorTokensByTheme } from "../styles/tokens";

describe("createFloatingTabBarOptions", () => {
  it.each([
    ["light", "rgba(23, 23, 23, 0.76)", "rgba(17, 24, 39, 0.06)"],
    ["dark", "rgba(229, 229, 229, 0.76)", "rgba(5, 5, 5, 0.06)"],
  ] as const)(
    "uses readable %s selection colors over a separate material backdrop",
    (theme, inactiveTint, shadowColor) => {
      const tokens = colorTokensByTheme[theme];
      const options = createFloatingTabBarOptions(34, tokens);
      expect(options.tabBarStyle).toMatchObject({
        position: "absolute",
        start: 12,
        end: 12,
        backgroundColor: "transparent",
        borderTopWidth: 0,
        borderRadius: 31,
        alignItems: "stretch",
      });
      expect(options.tabBarStyle.overflow).not.toBe("hidden");
      // Selection is painted once in the backdrop, never on individual buttons.
      expect(options.tabBarItemStyle.overflow).not.toBe("hidden");
      expect(options.tabBarLabelPosition).toBe("below-icon");
      expect(options.tabBarActiveBackgroundColor).toBe("transparent");
      expect(options.tabBarActiveTintColor).toBe(tokens.text.primary);
      expect(options.tabBarInactiveTintColor).toBe(inactiveTint);
      expect(options.tabBarStyle.boxShadow).toEqual([
        { offsetX: 0, offsetY: 2, blurRadius: 12, color: shadowColor },
      ]);
    },
  );

  it.each([
    [-8, 8, 70],
    [0, 8, 70],
    [24, 24, 86],
    [34, 34, 96],
  ])(
    "keeps a %i-point system inset outside the capsule and its touch targets",
    (inset, bottom, occlusion) => {
      const options = createFloatingTabBarOptions(
        inset,
        colorTokensByTheme.light,
      );
      expect(options.safeAreaInsets).toEqual({ bottom });
      expect(options.tabBarStyle).toMatchObject({
        bottom,
        height: 62,
        paddingHorizontal: 5,
        paddingTop: 6,
        paddingBottom: 6,
      });
      expect(options.tabBarItemStyle).toMatchObject({
        height: 50,
        paddingBottom: 0,
        marginHorizontal: 1,
      });
      expect(getFloatingTabBarInset(inset)).toBe(occlusion);
      // The player and viewport calculations share the visible bar's top edge.
      expect(getPlayerBarBottomOffset(inset, true)).toBe(occlusion + 12);
    },
  );

  it("preserves player clearance on screens without tabs", () => {
    expect(getPlayerBarBottomOffset(34, false)).toBe(58);
    expect(getPlayerBarBottomOffset(0, false)).toBe(24);
    expect(getPlayerBarBottomOffset(-8, false)).toBe(24);
  });
});

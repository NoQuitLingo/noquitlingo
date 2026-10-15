import { describe, expect, it } from "vitest";
import { createFloatingTabBarOptions } from "./tabBarStyle";
import { colorTokensByTheme } from "../styles/tokens";

describe("createFloatingTabBarOptions", () => {
  it.each(["light", "dark"] as const)(
    "uses %s theme colors with bottom safe-area ownership",
    (theme) => {
      const tokens = colorTokensByTheme[theme];
      const options = createFloatingTabBarOptions(34, tokens);
      expect(options.safeAreaInsets).toEqual({ bottom: 0 });
      expect(options.tabBarStyle).toMatchObject({
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 0,
        height: 88,
        paddingTop: 6,
        paddingBottom: 34,
        backgroundColor: tokens.surface.canvas,
      });
      expect(options.tabBarIconStyle).toMatchObject({ height: 20 });
      expect(options.tabBarActiveBackgroundColor).toBe(tokens.action.primaryBg);
      expect(options.tabBarActiveTintColor).toBe(tokens.action.primaryFg);
      expect(options.tabBarInactiveTintColor).toBe(tokens.text.muted);
    },
  );

  it.each([
    [-8, 54, 0],
    [0, 54, 0],
    [24, 78, 24],
  ])(
    "keeps compact rounded buttons flush with a %i-point bottom inset",
    (inset, height, paddingBottom) => {
      const options = createFloatingTabBarOptions(
        inset,
        colorTokensByTheme.light,
      );
      expect(options.tabBarStyle).toMatchObject({ height, paddingBottom });
      expect(options.tabBarItemStyle).toMatchObject({
        height: 47,
        paddingBottom: 0,
        borderRadius: 12,
      });
      expect(options.tabBarItemStyle).not.toHaveProperty(
        "borderBottomLeftRadius",
      );
      expect(options.tabBarItemStyle).not.toHaveProperty(
        "borderBottomRightRadius",
      );
      expect(
        Number(options.tabBarStyle.paddingTop) +
          Number(options.tabBarStyle.borderTopWidth) +
          Number(options.tabBarItemStyle.height) +
          paddingBottom,
      ).toBe(height);
      expect(options.safeAreaInsets).toEqual({ bottom: 0 });
    },
  );
});

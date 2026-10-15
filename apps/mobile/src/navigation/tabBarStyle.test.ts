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
        height: 94,
        paddingTop: 6,
        paddingBottom: 40,
        backgroundColor: tokens.surface.canvas,
      });
      expect(options.tabBarActiveBackgroundColor).toBe(tokens.action.primaryBg);
      expect(options.tabBarActiveTintColor).toBe(tokens.action.primaryFg);
      expect(options.tabBarInactiveTintColor).toBe(tokens.text.muted);
    },
  );

  it.each([
    [0, 60, 6],
    [24, 84, 30],
  ])(
    "keeps controls above a %i-point bottom inset without shrinking them",
    (inset, height, paddingBottom) => {
      const options = createFloatingTabBarOptions(
        inset,
        colorTokensByTheme.light,
      );
      expect(options.tabBarStyle).toMatchObject({ height, paddingBottom });
      expect(options.tabBarItemStyle.height).toBe(48);
      expect(options.safeAreaInsets).toEqual({ bottom: 0 });
    },
  );
});

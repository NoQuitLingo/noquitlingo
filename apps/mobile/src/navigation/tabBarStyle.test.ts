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
        backgroundColor: tokens.surface.canvas,
      });
      expect(options.tabBarActiveBackgroundColor).toBe(tokens.action.primaryBg);
      expect(options.tabBarActiveTintColor).toBe(tokens.action.primaryFg);
      expect(options.tabBarInactiveTintColor).toBe(tokens.text.muted);
    },
  );
});

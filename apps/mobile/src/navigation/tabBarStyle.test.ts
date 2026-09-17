import { describe, expect, it } from "vitest";

import {
  FLOATING_TAB_BAR_HEIGHT,
  FLOATING_TAB_ICON_SIZE,
  createFloatingTabBarOptions,
} from "./tabBarStyle";
import { colorTokensByTheme } from "../styles/tokens";

describe("createFloatingTabBarOptions", () => {
  it("keeps the mobile tab bar full-width and attached to the bottom", () => {
    const options = createFloatingTabBarOptions(34, colorTokensByTheme.light);

    expect(options.tabBarStyle).toMatchObject({
      position: "absolute",
      left: 0,
      right: 0,
      marginHorizontal: 0,
      bottom: 0,
      height: 60,
      paddingBottom: 6,
      borderTopWidth: 1,
      backgroundColor: colorTokensByTheme.light.surface.canvas,
      alignItems: "center",
    });
    expect(options.tabBarStyle).not.toHaveProperty("borderRadius");
    expect(options.tabBarStyle).not.toHaveProperty("borderWidth");
    expect(options.tabBarItemStyle).toMatchObject({
      height: 48,
      borderRadius: 12,
      marginHorizontal: 2,
      justifyContent: "center",
      paddingTop: 0,
      paddingBottom: 0,
    });
    expect(options.safeAreaInsets).toEqual({ bottom: 0 });
  });

  it("uses the compact Web mobile nav rhythm for labels and icons", () => {
    const options = createFloatingTabBarOptions(0, colorTokensByTheme.light);

    expect(options.tabBarStyle).toMatchObject({
      bottom: 0,
      paddingHorizontal: 6,
      paddingTop: 6,
      paddingBottom: 6,
    });
    expect(options.tabBarLabelStyle).toMatchObject({
      fontFamily: "Inter",
      fontSize: 10,
      fontWeight: "600",
      lineHeight: 11,
      marginTop: -1,
      marginBottom: 0,
    });
    expect(options.tabBarIconStyle).toMatchObject({
      marginTop: -2,
      marginBottom: -1,
    });
    expect(options.tabBarActiveBackgroundColor).toBe(
      colorTokensByTheme.light.action.primaryBg,
    );
    expect(options.tabBarActiveTintColor).toBe(
      colorTokensByTheme.light.action.primaryFg,
    );
    expect(options.tabBarInactiveTintColor).toBe(
      colorTokensByTheme.light.text.muted,
    );
    expect(FLOATING_TAB_BAR_HEIGHT).toBe(60);
    expect(FLOATING_TAB_ICON_SIZE).toBe(14);
  });
});

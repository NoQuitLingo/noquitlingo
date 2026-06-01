import { describe, expect, it } from "vitest";

import {
  FLOATING_TAB_ICON_SIZE,
  createFloatingTabBarOptions,
} from "./tabBarStyle";
import { colorTokens } from "../styles/tokens";

describe("createFloatingTabBarOptions", () => {
  it("keeps the mobile tab bar as a floating capsule above the safe area", () => {
    const options = createFloatingTabBarOptions(34);

    expect(options.tabBarStyle).toMatchObject({
      position: "absolute",
      left: 0,
      right: 0,
      marginHorizontal: 16,
      bottom: 24,
      height: 60,
      borderTopWidth: 0,
      borderWidth: 1,
      borderRadius: 30,
      backgroundColor: colorTokens.surface.card,
      alignItems: "center",
    });
    expect(options.tabBarItemStyle).toMatchObject({
      height: 48,
      borderRadius: 24,
      marginHorizontal: 2,
      justifyContent: "center",
      paddingTop: 0,
      paddingBottom: 0,
    });
    expect(options.safeAreaInsets).toEqual({ bottom: 0 });
  });

  it("uses the compact Web mobile nav rhythm for labels and icons", () => {
    const options = createFloatingTabBarOptions(0);

    expect(options.tabBarStyle).toMatchObject({
      bottom: 8,
      paddingHorizontal: 6,
      paddingTop: 6,
      paddingBottom: 6,
    });
    expect(options.tabBarLabelStyle).toMatchObject({
      fontFamily: "Inter",
      fontSize: 10,
      fontWeight: "700",
      lineHeight: 11,
      marginTop: -1,
      marginBottom: 0,
    });
    expect(options.tabBarIconStyle).toMatchObject({
      marginTop: -2,
      marginBottom: -1,
    });
    expect(options.tabBarActiveBackgroundColor).toBe(
      colorTokens.action.primaryBg,
    );
    expect(options.tabBarActiveTintColor).toBe(colorTokens.text.inverse);
    expect(options.tabBarInactiveTintColor).toBe(colorTokens.text.muted);
    expect(FLOATING_TAB_ICON_SIZE).toBe(14);
  });
});

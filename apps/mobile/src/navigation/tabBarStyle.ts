import type { TextStyle, ViewStyle } from "react-native";

import { colorTokens } from "../styles/tokens";

export const FLOATING_TAB_ICON_SIZE = 14;

type FloatingTabBarOptions = {
  safeAreaInsets: { bottom: number };
  tabBarStyle: ViewStyle;
  tabBarItemStyle: ViewStyle;
  tabBarLabelStyle: TextStyle;
  tabBarIconStyle: ViewStyle;
  tabBarActiveBackgroundColor: string;
  tabBarActiveTintColor: string;
  tabBarInactiveTintColor: string;
};

export function createFloatingTabBarOptions(
  bottomInset: number,
): FloatingTabBarOptions {
  const bottom = Math.max(bottomInset - 10, 8);

  return {
    safeAreaInsets: { bottom: 0 },
    tabBarStyle: {
      position: "absolute",
      left: 0,
      right: 0,
      marginHorizontal: 16,
      bottom,
      height: 60,
      paddingHorizontal: 6,
      paddingTop: 6,
      paddingBottom: 6,
      borderTopWidth: 0,
      borderWidth: 1,
      borderColor: colorTokens.border.default,
      borderRadius: 30,
      backgroundColor: colorTokens.surface.card,
      alignItems: "center",
      shadowColor: colorTokens.text.primary,
      shadowOffset: { width: 0, height: 10 },
      shadowOpacity: 0.12,
      shadowRadius: 24,
      elevation: 12,
    },
    tabBarItemStyle: {
      height: 48,
      borderRadius: 24,
      marginHorizontal: 2,
      marginVertical: 0,
      justifyContent: "center",
      paddingTop: 0,
      paddingBottom: 0,
      overflow: "hidden",
    },
    tabBarLabelStyle: {
      fontFamily: "Inter",
      fontSize: 10,
      fontWeight: "700",
      lineHeight: 11,
      marginTop: -1,
      marginBottom: 0,
    },
    tabBarIconStyle: {
      marginTop: -2,
      marginBottom: -1,
    },
    tabBarActiveBackgroundColor: colorTokens.action.primaryBg,
    tabBarActiveTintColor: colorTokens.text.inverse,
    tabBarInactiveTintColor: colorTokens.text.muted,
  };
}

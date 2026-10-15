import type { TextStyle, ViewStyle } from "react-native";

import type { ColorTokens } from "../styles/tokens";

export const FLOATING_TAB_BAR_HEIGHT = 60;
export const FLOATING_TAB_ICON_SIZE = 14;

export function getPlayerBarBottomOffset(
  bottomInset: number,
  isTabScreen: boolean,
) {
  return (
    Math.max(0, bottomInset) + (isTabScreen ? FLOATING_TAB_BAR_HEIGHT + 12 : 24)
  );
}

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
  colors: ColorTokens,
): FloatingTabBarOptions {
  const verticalPadding = 6;
  const bottomSafeArea = Math.max(0, bottomInset);

  return {
    safeAreaInsets: { bottom: 0 },
    tabBarStyle: {
      position: "absolute",
      left: 0,
      right: 0,
      marginHorizontal: 0,
      bottom: 0,
      // The bar paints the system inset; tab highlights stay above it.
      height: FLOATING_TAB_BAR_HEIGHT + bottomSafeArea,
      paddingHorizontal: 6,
      paddingTop: verticalPadding,
      paddingBottom: verticalPadding + bottomSafeArea,
      borderTopWidth: 1,
      borderColor: colors.border.default,
      backgroundColor: colors.surface.canvas,
      alignItems: "center",
    },
    tabBarItemStyle: {
      height: FLOATING_TAB_BAR_HEIGHT - verticalPadding * 2 - 1,
      borderRadius: 12,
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
      fontWeight: "600",
      lineHeight: 11,
      marginTop: -1,
      marginBottom: 0,
    },
    tabBarIconStyle: {
      marginTop: -2,
      marginBottom: -1,
    },
    tabBarActiveBackgroundColor: colors.action.primaryBg,
    tabBarActiveTintColor: colors.action.primaryFg,
    tabBarInactiveTintColor: colors.text.muted,
  };
}

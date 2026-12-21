import type { TextStyle, ViewStyle } from "react-native";

import { MINI_PLAYER_GUTTER } from "../components/ui/miniPlayerDockGeometry";
import { rgbaToken, type ColorTokens } from "../styles/tokens";
import { USE_ANDROID_GLASS_TABS } from "./androidTabTrial";

// Keep the global mini-player and content-clearance helpers on the same geometry.
// Keep Android's narrower capsule compact; the gesture gap stays external.
export const FLOATING_TAB_BAR_HEIGHT = 56;
export const FLOATING_TAB_BAR_RADIUS = FLOATING_TAB_BAR_HEIGHT / 2;
export const FLOATING_TAB_BAR_INNER_INSET = 6;
export const FLOATING_TAB_ICON_SIZE = USE_ANDROID_GLASS_TABS ? 24 : 20;

function getFloatingTabBarBottom(bottomInset: number) {
  return Math.max(8, bottomInset);
}

/** Distance from the screen bottom to the top of the floating bar. */
export function getFloatingTabBarInset(bottomInset: number) {
  return getFloatingTabBarBottom(bottomInset) + FLOATING_TAB_BAR_HEIGHT;
}

export function getPlayerBarBottomOffset(
  bottomInset: number,
  isTabScreen: boolean,
) {
  return isTabScreen
    ? getFloatingTabBarInset(bottomInset) + MINI_PLAYER_GUTTER
    : Math.max(0, bottomInset) + 24;
}

type FloatingTabBarOptions = {
  safeAreaInsets: { bottom: number };
  tabBarLabelPosition: "below-icon";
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
  const verticalPadding = FLOATING_TAB_BAR_INNER_INSET;
  const itemMargin = 1;
  const bottom = getFloatingTabBarBottom(bottomInset);

  return {
    // Include the external gap in the navigator's keyboard-hide travel.
    // The explicit padding below keeps it out of the visible capsule.
    safeAreaInsets: { bottom },
    tabBarLabelPosition: "below-icon",
    tabBarStyle: {
      position: "absolute",
      start: 12,
      end: 12,
      marginHorizontal: 0,
      // The gesture inset is outside the visible capsule, never inside a tab.
      bottom,
      height: FLOATING_TAB_BAR_HEIGHT,
      // The end item's margin completes the same inset as the top and bottom.
      paddingHorizontal: verticalPadding - itemMargin,
      paddingTop: verticalPadding,
      paddingBottom: verticalPadding,
      borderTopWidth: 0,
      borderRadius: FLOATING_TAB_BAR_RADIUS,
      backgroundColor: "transparent",
      elevation: 0,
      boxShadow: [
        {
          offsetX: 0,
          offsetY: 2,
          blurRadius: 12,
          color: rgbaToken(colors.overlay.scrimRgb, 0.06),
        },
      ],
      alignItems: "stretch",
    },
    tabBarItemStyle: {
      height: FLOATING_TAB_BAR_HEIGHT - verticalPadding * 2,
      marginHorizontal: itemMargin,
      marginVertical: 0,
      justifyContent: "center",
      paddingTop: 0,
      paddingBottom: 0,
    },
    tabBarLabelStyle: {
      fontFamily: "Inter",
      fontSize: 10,
      fontWeight: "600",
      lineHeight: 12,
      marginTop: 1,
      marginBottom: 0,
    },
    tabBarIconStyle: {
      height: 24,
      marginTop: 0,
      marginBottom: 0,
    },
    tabBarActiveBackgroundColor: "transparent",
    tabBarActiveTintColor: colors.text.primary,
    tabBarInactiveTintColor: rgbaToken(colors.action.primaryBgRgb, 0.76),
  };
}

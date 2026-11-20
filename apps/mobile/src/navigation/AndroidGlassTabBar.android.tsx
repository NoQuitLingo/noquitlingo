import type { BottomTabBarProps } from "expo-router/js-tabs";
import {
  AndroidGlassBottomTabs,
  AndroidGlassTab,
} from "expo-android-glass-view";
import { memo } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";

import { useIsHomeSetupVisible } from "../features/nav/useHomeSetup";
import { useMobileTheme } from "../theme/mobileThemeContext";
import { AndroidTabIcon } from "./AndroidTabIcon.android";
import {
  FLOATING_TAB_BAR_HEIGHT,
  FLOATING_TAB_ICON_SIZE,
  getFloatingTabBarInset,
} from "./tabBarStyle";

export default function AndroidGlassTabBar({
  state,
  descriptors,
  navigation,
  insets,
  onOwnedAccessibilitySelect,
}: BottomTabBarProps & { onOwnedAccessibilitySelect?: (key: string) => void }) {
  const { colors, colorScheme } = useMobileTheme();
  const setupVisible = useIsHomeSetupVisible();
  if (setupVisible) return null;

  // The detailed light material needs AGSL; preserve prior blur on older Android.
  const supportsRuntimeShaders = Number(Platform.Version) >= 33;
  // Expo Router translates href:null into display:none for custom JS tab bars.
  const routes = state.routes.filter(
    (route) =>
      StyleSheet.flatten(descriptors[route.key].options.tabBarItemStyle)
        ?.display !== "none",
  );
  const focusedKey = state.routes[state.index]?.key;
  const selectedIndex = routes.findIndex((route) => route.key === focusedKey);

  // A hidden route must never select a visible tab accidentally.
  if (selectedIndex < 0) return null;

  const selectTab = (index: number) => {
    const route = routes[index];
    if (!route) return;
    if (onOwnedAccessibilitySelect) {
      onOwnedAccessibilitySelect(route.key);
      return;
    }
    const event = navigation.emit({
      type: "tabPress",
      target: route.key,
      canPreventDefault: true,
    });
    if (!event.defaultPrevented) {
      navigation.navigate(route.name, route.params);
    }
  };

  return (
    <AndroidGlassBottomTabs
      selectedIndex={selectedIndex}
      onTabSelected={selectTab}
      minimized={false}
      theme={colorScheme}
      // Clear transmission with a nonfolding edge field on supported Android.
      // The held selector retains its own lens, contour and spectral treatment.
      shadow
      vibrancy={colorScheme === "light" ? !supportsRuntimeShaders : undefined}
      blurRadius={
        colorScheme === "light" ? (supportsRuntimeShaders ? 0 : 6) : undefined
      }
      refractionHeight={
        colorScheme === "light"
          ? supportsRuntimeShaders
            ? 12
            : FLOATING_TAB_BAR_HEIGHT * (24 / 64)
          : undefined
      }
      refractionAmount={
        colorScheme === "light"
          ? supportsRuntimeShaders
            ? 2.5
            : FLOATING_TAB_BAR_HEIGHT / 2
          : undefined
      }
      accentColor={colors.action.primaryBg}
      fallbackColor={colors.surface.canvas}
      style={[
        styles.bar,
        {
          height: FLOATING_TAB_BAR_HEIGHT,
          bottom:
            getFloatingTabBarInset(insets.bottom) - FLOATING_TAB_BAR_HEIGHT,
        },
      ]}
    >
      {routes.map((route, index) => {
        const { options } = descriptors[route.key];
        const label =
          typeof options.tabBarLabel === "string"
            ? options.tabBarLabel
            : (options.title ?? route.name);
        return (
          <View
            key={route.key}
            collapsable={false}
            testID={options.tabBarButtonTestID}
            accessible
            accessibilityRole="tab"
            accessibilityLabel={options.tabBarAccessibilityLabel ?? label}
            accessibilityState={{ selected: index === selectedIndex }}
            accessibilityActions={[{ name: "activate" }]}
            onAccessibilityAction={(event) => {
              if (event.nativeEvent.actionName === "activate") selectTab(index);
            }}
            style={styles.tabContent}
          >
            <GlassTabContent
              name={route.name}
              tabKey={route.key}
              label={label}
              badge={options.tabBarBadge}
              icon={options.tabBarIcon}
            />
          </View>
        );
      })}
    </AndroidGlassBottomTabs>
  );
}

// Both native-drawn variants are independent of selection. Avoid rebuilding
// their SVG/text trees while a cold page is mounting.
const GlassTabContent = memo(function GlassTabContent({
  name,
  tabKey,
  label,
  badge,
  icon,
}: {
  name: string;
  tabKey: string;
  label: string;
  badge?: string | number;
  icon?: BottomTabBarProps["descriptors"][string]["options"]["tabBarIcon"];
}) {
  const { colors } = useMobileTheme();
  return (
    <>
      {[false, true].map((isSelected) => (
        <View
          key={isSelected ? "selected" : "default"}
          nativeID={isSelected ? "android-glass-tab-selected" : undefined}
          collapsable={false}
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.tabContent, isSelected && styles.selectedContent]}
        >
          <AndroidGlassTab
            label={label}
            labelStyle={[
              styles.label,
              {
                color: colors.text.primary,
                fontWeight: isSelected ? "700" : "500",
              },
            ]}
            icon={
              <View style={styles.icon}>
                <AndroidTabIcon
                  name={name}
                  tabKey={tabKey}
                  focused={isSelected}
                  color={colors.text.primary}
                  size={FLOATING_TAB_ICON_SIZE}
                  fallback={icon?.({
                    focused: isSelected,
                    color: colors.text.primary,
                    size: FLOATING_TAB_ICON_SIZE,
                  })}
                />
                {badge != null ? (
                  <View
                    style={[
                      styles.badge,
                      { backgroundColor: colors.status.errorContainer },
                    ]}
                  >
                    <Text
                      style={[styles.badgeText, { color: colors.status.error }]}
                    >
                      {badge}
                    </Text>
                  </View>
                ) : null}
              </View>
            }
          />
        </View>
      ))}
    </>
  );
});

const styles = StyleSheet.create({
  bar: {
    position: "absolute",
    overflow: "visible",
    start: "5.2%",
    end: "5.2%",
    // Match native TabsGeometry: wider end spacing lets the selector extend
    // beyond its slot while keeping a 4dp inset inside the capsule.
    paddingHorizontal: 10,
  },
  tabContent: {
    width: "100%",
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
    gap: 1,
  },
  // Native glass draws this template directly only in the accent layer. It
  // must stay laid out, but never paint over the normal template in the base.
  selectedContent: {
    ...StyleSheet.absoluteFill,
    opacity: 0,
  },
  label: {
    fontFamily: "Inter",
    fontSize: 9,
    lineHeight: 11,
    // Align the text baseline without moving the now-matched icon centers.
    transform: [{ translateY: -2.5 }],
    includeFontPadding: false,
    fontWeight: "500",
  },
  icon: {
    width: 30,
    height: 30,
    alignItems: "center",
    justifyContent: "center",
  },
  badge: {
    position: "absolute",
    top: -3,
    end: -8,
    minWidth: 14,
    height: 14,
    borderRadius: 7,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: {
    fontSize: 10,
    fontWeight: "700",
    lineHeight: 12,
  },
});

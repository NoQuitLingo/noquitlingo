import { useEffect, useState } from "react";
import { AccessibilityInfo, Platform, StyleSheet, View } from "react-native";
import { BlurView } from "expo-blur";
import {
  GlassView,
  isGlassEffectAPIAvailable,
  isLiquidGlassAvailable,
} from "expo-glass-effect";

import { rgbaToken } from "../styles/tokens";
import { createThemedStyles } from "../theme/mobileTheme";
import { useMobileTheme, useThemedStyles } from "../theme/mobileThemeContext";
import { FLOATING_TAB_BAR_RADIUS } from "./tabBarStyle";
import { FloatingTabSelection } from "./FloatingTabSelection";

export function FloatingTabBarBackground() {
  const { colorScheme, colors } = useMobileTheme();
  const styles = useThemedStyles(stylesByTheme);
  // Stay opaque until the native accessibility preference is known.
  const [reduceTransparency, setReduceTransparency] = useState(true);

  useEffect(() => {
    if (Platform.OS !== "ios") return;
    let active = true;
    let receivedChange = false;
    const subscription = AccessibilityInfo.addEventListener(
      "reduceTransparencyChanged",
      (enabled) => {
        receivedChange = true;
        if (active) setReduceTransparency(enabled);
      },
    );
    void AccessibilityInfo.isReduceTransparencyEnabled()
      .then((enabled) => {
        if (active && !receivedChange) setReduceTransparency(enabled);
      })
      .catch(() => {
        // An unavailable preference must not enable transparency by default.
      });
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  let material;
  if (Platform.OS !== "ios" || reduceTransparency) {
    // Android keeps a lightweight themed surface without a full-screen blur target.
    material = <View testID="mobile-tab-bar-solid" style={styles.solid} />;
  } else if (isLiquidGlassAvailable() && isGlassEffectAPIAvailable()) {
    material = (
      <GlassView
        testID="mobile-tab-bar-glass"
        glassEffectStyle="regular"
        colorScheme={colorScheme}
        tintColor={rgbaToken(colors.surface.pageRgb, 0.22)}
        style={styles.material}
      />
    );
  } else {
    material = (
      <BlurView
        testID="mobile-tab-bar-blur"
        tint={
          colorScheme === "dark"
            ? "systemChromeMaterialDark"
            : "systemChromeMaterialLight"
        }
        intensity={100}
        style={styles.blur}
      />
    );
  }

  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={StyleSheet.absoluteFill}
    >
      {material}
      <FloatingTabSelection />
    </View>
  );
}

const stylesByTheme = createThemedStyles(({ colors }) => {
  const material = {
    ...StyleSheet.absoluteFill,
    borderRadius: FLOATING_TAB_BAR_RADIUS,
  };
  return {
    material,
    solid: {
      ...material,
      backgroundColor: colors.surface.page,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border.default,
    },
    // Clip only the blur fallback, not native glass's rim or its ancestors.
    blur: { ...material, overflow: "hidden" },
  };
});

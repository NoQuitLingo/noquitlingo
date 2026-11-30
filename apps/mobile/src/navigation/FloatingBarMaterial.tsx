import { useEffect, useState } from "react";
import { AccessibilityInfo, Platform, StyleSheet, View } from "react-native";
import { BlurView } from "expo-blur";
import {
  GlassView,
  isGlassEffectAPIAvailable,
  isLiquidGlassAvailable,
} from "expo-glass-effect";

import { MiniPlayerScrollEdgeView } from "../../modules/mini-player-edge";
import { rgbaToken } from "../styles/tokens";
import { createThemedStyles } from "../theme/mobileTheme";
import { useMobileTheme, useThemedStyles } from "../theme/mobileThemeContext";

export function FloatingBarMaterial({
  cornerRadius,
  testID,
  scrollEdgeRoute,
}: {
  cornerRadius: number;
  testID: string;
  scrollEdgeRoute?: string | null;
}) {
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

  const shape = { borderRadius: cornerRadius };
  if (Platform.OS !== "ios" || reduceTransparency) {
    return <View testID={`${testID}-solid`} style={[styles.solid, shape]} />;
  }
  if (isLiquidGlassAvailable() && isGlassEffectAPIAvailable()) {
    if (scrollEdgeRoute !== undefined && MiniPlayerScrollEdgeView) {
      return (
        <MiniPlayerScrollEdgeView
          testID={`${testID}-glass`}
          activeRoute={scrollEdgeRoute}
          cornerRadius={cornerRadius}
          pointerEvents="none"
          style={StyleSheet.absoluteFill}
        />
      );
    }
    return (
      <GlassView
        testID={`${testID}-glass`}
        glassEffectStyle="regular"
        colorScheme={colorScheme}
        tintColor={rgbaToken(colors.surface.pageRgb, 0.22)}
        style={[StyleSheet.absoluteFill, shape]}
      />
    );
  }
  return (
    <BlurView
      testID={`${testID}-blur`}
      tint={
        colorScheme === "dark"
          ? "systemChromeMaterialDark"
          : "systemChromeMaterialLight"
      }
      intensity={100}
      style={[styles.blur, shape]}
    />
  );
}

const stylesByTheme = createThemedStyles(({ colors }) => ({
  solid: {
    ...StyleSheet.absoluteFill,
    backgroundColor: colors.surface.page,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border.default,
  },
  // Clip the blur fallback, not the native glass's rim.
  blur: { ...StyleSheet.absoluteFill, overflow: "hidden" },
}));

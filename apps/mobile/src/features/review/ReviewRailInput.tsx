/** @jsxImportSource react */
import { Platform, StyleSheet, type ViewProps } from "react-native";
import {
  requireNativeViewManager,
  requireOptionalNativeModule,
} from "expo-modules-core";
import Animated, {
  type SharedValue,
  useAnimatedProps,
} from "react-native-reanimated";

const native =
  Platform.OS === "android"
    ? requireOptionalNativeModule<{ wake?: () => Promise<void> }>(
        "ReviewRailInput",
      )
    : null;

export function wakeReviewRail() {
  void native?.wake?.().catch(() => undefined);
}

const Input = native
  ? Animated.createAnimatedComponent(
      requireNativeViewManager<ViewProps & { tracking?: boolean }>(
        "ReviewRailInput",
      ),
    )
  : null;

// No touch target or pixels. RNGH still owns the gesture. Older binaries and
// other platforms use the same rail without the Android input-delivery hint.
export function ReviewRailInput({ held }: { held: SharedValue<boolean> }) {
  const props = useAnimatedProps(() => ({ tracking: held.get() }));
  return Input ? (
    <Input
      animatedProps={props}
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
      style={StyleSheet.absoluteFill}
    />
  ) : null;
}

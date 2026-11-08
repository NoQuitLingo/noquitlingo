import { Pressable, StyleSheet, type PressableProps } from "react-native";
import {
  markStartupPhase,
  STARTUP_TIMELINE_ENABLED,
} from "../features/diagnostics/startupTimeline";
import { useFloatingTabSelectionTarget } from "./FloatingTabSelection";
import {
  markTabNavigationTrace,
  startTabNavigationTrace,
} from "./tabNavigationTrace";

// Selection is the feedback: do not dim the whole tab or flash an Android ripple
// before the destination's selected colors appear.
type MobileTabBarButtonProps = PressableProps & {
  isNavigationFocused?: () => boolean;
};

export function MobileTabBarButton({
  isNavigationFocused,
  ...props
}: MobileTabBarButtonProps) {
  const target = useFloatingTabSelectionTarget(
    props["aria-selected"] ?? props.accessibilityState?.selected ?? false,
  );
  const style = props.style;
  const isVertical =
    typeof style !== "function" &&
    StyleSheet.flatten(style)?.flexDirection === "column";

  return (
    <Pressable
      {...props}
      ref={target.ref}
      style={isVertical ? [style, styles.vertical] : style}
      onLayout={(event) => {
        markTabNavigationTrace("button-layout");
        props.onLayout?.(event);
        target.onLayout?.();
      }}
      android_ripple={undefined}
      onPress={(event) => {
        startTabNavigationTrace(props.testID);
        if (STARTUP_TIMELINE_ENABLED && props.testID === "mobile-tab-home") {
          markStartupPhase("home-navigation-press", false);
        }
        props.onPress?.(event);
        markTabNavigationTrace("navigation-returned");
        // Read the navigator after dispatch: canceled presses must not select.
        // Start cached motion now, without waiting for the page render/effects.
        if (isNavigationFocused?.()) target.select();
      }}
    />
  );
}

const styles = StyleSheet.create({
  vertical: {
    // Center the icon/label group independently of the bar-owned system inset.
    justifyContent: "center",
    paddingVertical: 0,
  },
});

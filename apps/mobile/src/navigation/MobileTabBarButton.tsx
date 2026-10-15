import { Pressable, StyleSheet, type PressableProps } from "react-native";
import {
  markStartupPhase,
  STARTUP_TIMELINE_ENABLED,
} from "../features/diagnostics/startupTimeline";

// Selection is the feedback: do not dim the whole tab or flash an Android ripple
// before the destination's selected colors appear.
export function MobileTabBarButton(props: PressableProps) {
  const style = props.style;
  const isVertical =
    typeof style !== "function" &&
    StyleSheet.flatten(style)?.flexDirection === "column";

  return (
    <Pressable
      {...props}
      style={isVertical ? [style, styles.vertical] : style}
      android_ripple={undefined}
      onPress={
        STARTUP_TIMELINE_ENABLED && props.testID === "mobile-tab-home"
          ? (event) => {
              markStartupPhase("home-navigation-press", false);
              props.onPress?.(event);
            }
          : props.onPress
      }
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

import { Pressable, type PressableProps } from "react-native";
import {
  markStartupPhase,
  STARTUP_TIMELINE_ENABLED,
} from "../features/diagnostics/startupTimeline";

// Selection is the feedback: do not dim the whole tab or flash an Android ripple
// before the destination's selected colors appear.
export function MobileTabBarButton(props: PressableProps) {
  return (
    <Pressable
      {...props}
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

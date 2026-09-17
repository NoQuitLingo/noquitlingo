import { Pressable, type PressableProps } from "react-native";

// Selection is the feedback: do not dim the whole tab or flash an Android ripple
// before the destination's selected colors appear.
export function MobileTabBarButton(props: PressableProps) {
  return <Pressable {...props} android_ripple={undefined} />;
}

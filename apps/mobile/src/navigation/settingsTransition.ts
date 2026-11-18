import { Platform } from "react-native";
import { motionTokens } from "../styles/tokens";

// iOS needs a custom push to honor duration. Android's iOS-style preset uses
// shortAnimTime instead of slide_from_right's mediumAnimTime.
export const settingsTransition = {
  animation: Platform.OS === "ios" ? "simple_push" : "ios_from_right",
  animationDuration: motionTokens.duration.standard,
} as const;

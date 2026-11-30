import { AndroidGlassView } from "expo-android-glass-view";
import { StyleSheet } from "react-native";
import { useMobileTheme } from "../theme/mobileThemeContext";
import { getAndroidBarGlassProps } from "./androidBarGlass";

export function FloatingBarMaterial({
  cornerRadius,
  testID,
}: {
  cornerRadius: number;
  testID: string;
}) {
  const theme = useMobileTheme();
  return (
    <AndroidGlassView
      {...getAndroidBarGlassProps(theme)}
      testID={`${testID}-glass`}
      tabBarSurface
      cornerRadius={cornerRadius}
      shadow={false}
      style={StyleSheet.absoluteFill}
    />
  );
}

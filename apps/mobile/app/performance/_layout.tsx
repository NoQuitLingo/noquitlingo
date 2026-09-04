import { Stack } from "expo-router";

import { useMobileTheme } from "../../src/theme/mobileThemeContext";
export default function PerformanceLayout() {
  const { surfaces } = useMobileTheme();
  return (
    <Stack
      screenOptions={{ headerShown: false, contentStyle: surfaces.page }}
    />
  );
}

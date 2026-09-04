import { Stack } from "expo-router";

import { useMobileTheme } from "../../src/theme/mobileThemeContext";
export default function SettingsLayout() {
  const { surfaces } = useMobileTheme();
  return (
    <Stack
      screenOptions={{
        animation: "slide_from_right",
        contentStyle: surfaces.page,
        headerShown: false,
      }}
    />
  );
}

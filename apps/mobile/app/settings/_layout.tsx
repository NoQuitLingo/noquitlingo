import { Stack } from "expo-router";

import { settingsTransition } from "../../src/navigation/settingsTransition";
import { useMobileTheme } from "../../src/theme/mobileThemeContext";

export default function SettingsLayout() {
  const { surfaces } = useMobileTheme();
  return (
    <Stack
      screenOptions={{
        ...settingsTransition,
        contentStyle: surfaces.page,
        headerShown: false,
      }}
    />
  );
}

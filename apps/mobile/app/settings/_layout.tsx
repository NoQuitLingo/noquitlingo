import { Stack } from "expo-router";
import { Platform } from "react-native";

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
    >
      {Platform.OS !== "web" ? (
        <Stack.Screen
          name="change-password"
          options={{
            presentation: "formSheet",
            animation: "default",
            sheetAllowedDetents: "fitToContents",
            sheetGrabberVisible: true,
            contentStyle: surfaces.pageBackground,
          }}
        />
      ) : null}
    </Stack>
  );
}

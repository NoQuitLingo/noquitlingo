import { Stack } from "expo-router";
import { Platform } from "react-native";

import { useAuthStore } from "@noquitlingo/store";
import { canManageExtensions } from "../../src/features/settings/extension-pairing";
import { settingsTransition } from "../../src/navigation/settingsTransition";
import { useMobileTheme } from "../../src/theme/mobileThemeContext";

export default function SettingsLayout() {
  const { surfaces } = useMobileTheme();
  const extensionsAllowed = useAuthStore(canManageExtensions);
  return (
    <Stack
      screenOptions={{
        ...settingsTransition,
        contentStyle: surfaces.page,
        headerShown: false,
      }}
    >
      {/* While auth restores, fall back to Account, not the password sheet. */}
      <Stack.Screen name="account" />
      <Stack.Protected guard={extensionsAllowed}>
        <Stack.Screen name="extensions" />
      </Stack.Protected>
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

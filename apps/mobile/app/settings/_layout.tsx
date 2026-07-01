import { Stack } from "expo-router";

import { surfaceStyles } from "../../src/styles/surfaces";

export default function SettingsLayout() {
  return (
    <Stack
      screenOptions={{
        animation: "slide_from_right",
        contentStyle: surfaceStyles.page,
        headerShown: false,
      }}
    />
  );
}

import { Stack } from "expo-router";

import { useMobileTheme } from "../../src/theme/mobileThemeContext";
export default function PodcastLayout() {
  const { surfaces } = useMobileTheme();
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        animation: "none",
        contentStyle: surfaces.page,
      }}
    >
      <Stack.Screen
        name="player"
        options={{
          presentation: "transparentModal",
          contentStyle: { backgroundColor: "transparent" },
        }}
      />
    </Stack>
  );
}

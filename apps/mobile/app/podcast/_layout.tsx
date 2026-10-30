import { Stack } from "expo-router";
import { Platform } from "react-native";

import { getPodcastPlayerPresentation } from "../../src/features/podcast/podcastPlayerPresentation";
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
          presentation: getPodcastPlayerPresentation(Platform.OS).presentation,
          contentStyle: { backgroundColor: "transparent" },
        }}
      />
    </Stack>
  );
}

import { Stack } from "expo-router";
import { Platform } from "react-native";

import { getNormalPlayerPresentation } from "../../src/features/player/normalPlayerPresentation";
import { useBoundedViewport } from "../../src/lib/mobileWindowInsets";
import { useMobileTheme } from "../../src/theme/mobileThemeContext";
export default function PodcastLayout() {
  const { surfaces } = useMobileTheme();
  const bounded = useBoundedViewport();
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
          ...(bounded && { animation: "fade", animationDuration: 160 }),
          presentation: getNormalPlayerPresentation(Platform.OS).presentation,
          contentStyle: { backgroundColor: "transparent" },
        }}
      />
    </Stack>
  );
}

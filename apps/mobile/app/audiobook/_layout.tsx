import { Stack } from "expo-router";
import { Platform } from "react-native";

import { getNormalPlayerPresentation } from "../../src/features/player/normalPlayerPresentation";
import { useBoundedViewport } from "../../src/lib/mobileWindowInsets";
import { useMobileTheme } from "../../src/theme/mobileThemeContext";
export default function AudiobookLayout() {
  const { surfaces } = useMobileTheme();
  const bounded = useBoundedViewport();
  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: surfaces.page }}>
      <Stack.Screen
        name="listen/[bookId]"
        options={{
          animation: bounded ? "fade" : "none",
          ...(bounded && { animationDuration: 160 }),
          presentation: getNormalPlayerPresentation(Platform.OS).presentation,
          contentStyle: { backgroundColor: "transparent" },
        }}
      />
    </Stack>
  );
}

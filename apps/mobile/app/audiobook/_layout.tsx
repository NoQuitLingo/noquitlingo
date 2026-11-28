import { Stack } from "expo-router";
import { Platform } from "react-native";

import { getNormalPlayerPresentation } from "../../src/features/player/normalPlayerPresentation";
import { useMobileTheme } from "../../src/theme/mobileThemeContext";
export default function AudiobookLayout() {
  const { surfaces } = useMobileTheme();
  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: surfaces.page }}>
      <Stack.Screen
        name="listen/[bookId]"
        options={{
          animation: "none",
          presentation: getNormalPlayerPresentation(Platform.OS).presentation,
          contentStyle: { backgroundColor: "transparent" },
        }}
      />
    </Stack>
  );
}

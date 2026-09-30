import { Stack } from "expo-router";

import { useMobileTheme } from "../../src/theme/mobileThemeContext";
import { ReadingNavigationFlowProvider } from "../../src/features/reading/ReadingNavigationFlow";
export default function ReadingLayout() {
  const { surfaces } = useMobileTheme();
  return (
    <ReadingNavigationFlowProvider>
      <Stack
        screenOptions={{ headerShown: false, contentStyle: surfaces.page }}
      />
    </ReadingNavigationFlowProvider>
  );
}

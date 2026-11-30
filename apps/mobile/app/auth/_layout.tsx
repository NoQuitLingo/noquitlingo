import { Stack } from "expo-router";

import { SignupInvitationDraftProvider } from "../../src/features/auth/signup-invitation";
import { useMobileTheme } from "../../src/theme/mobileThemeContext";

export default function AuthLayout() {
  const { surfaces } = useMobileTheme();
  return (
    <SignupInvitationDraftProvider>
      <Stack
        screenOptions={{ headerShown: false, contentStyle: surfaces.page }}
      />
    </SignupInvitationDraftProvider>
  );
}

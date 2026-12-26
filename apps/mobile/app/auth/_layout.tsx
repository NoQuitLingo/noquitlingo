import { Stack } from "expo-router";
import { useEffect, useState } from "react";
import { useAuthStore, useSettingsStore } from "@noquitlingo/store";

import {
  createRegistrationChecks,
  RegistrationChecksContext,
} from "../../src/features/auth/use-sign-in-discovery";
import { SignupInvitationDraftProvider } from "../../src/features/auth/signup-invitation";
import { useMobileTheme } from "../../src/theme/mobileThemeContext";

export default function AuthLayout() {
  const { surfaces } = useMobileTheme();
  const [checks, setChecks] = useState(createRegistrationChecks);
  useEffect(() => {
    // Invalidate immediately even if a switch away and back is batched.
    // A new context also restarts the focused read on the same server.
    function invalidate() {
      checks.clear();
      setChecks(createRegistrationChecks());
    }
    const offServer = useSettingsStore.subscribe((next, prev) => {
      if (
        next.backendOverrideEnabled !== prev.backendOverrideEnabled ||
        next.backendBaseUrl !== prev.backendBaseUrl
      )
        invalidate();
    });
    const offAccount = useAuthStore.subscribe((next, prev) => {
      if (
        next.sessionScope !== prev.sessionScope ||
        next.user?.id !== prev.user?.id
      )
        invalidate();
    });
    return () => {
      offServer();
      offAccount();
      checks.clear();
    };
  }, [checks]);
  return (
    <RegistrationChecksContext.Provider value={checks}>
      <SignupInvitationDraftProvider>
        <Stack
          screenOptions={{ headerShown: false, contentStyle: surfaces.page }}
        />
      </SignupInvitationDraftProvider>
    </RegistrationChecksContext.Provider>
  );
}

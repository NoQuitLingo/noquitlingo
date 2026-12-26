import {
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  Text,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { LogOut } from "lucide-react-native";
import { authService } from "@noquitlingo/api";
import { useI18n } from "@noquitlingo/i18n/react";
import { useAuthStore } from "@noquitlingo/store";
import { NativeNoticeHost } from "../../src/components/ui/NativeNoticeHost";
import { EmailVerificationCard } from "../../src/features/settings/EmailVerificationCard";
import { useMobileTheme } from "../../src/theme/mobileThemeContext";

export default function VerifyEmailScreen() {
  const { t } = useI18n();
  const { colors, surfaces } = useMobileTheme();
  const { user, sessionScope, refreshUser, logout } = useAuthStore();
  const current = authService.captureRuntimeGuard();
  const stillGated = () => {
    const latest = useAuthStore.getState();
    return (
      current() &&
      latest.sessionScope === sessionScope &&
      latest.user?.id === user?.id &&
      latest.user?.email_verification_required &&
      latest.user.is_verified !== true
    );
  };
  const refreshAfterVerification = async () => {
    if (!stillGated()) return;
    await refreshUser();
    // A shared refresh may have started before confirmation. Read the profile
    // once more only if this same account is still gated. Never replay the code.
    if (stillGated()) await refreshUser();
  };
  return (
    <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaces.page}>
      {user?.is_verified !== true ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("auth:account.actions.logOut")}
          onPress={() => void logout()}
          className="mx-3 my-2 h-12 w-12 items-center justify-center self-start rounded-full active:bg-surface-subtle"
        >
          <LogOut size={22} color={colors.text.secondary} />
        </Pressable>
      ) : null}
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{
            flexGrow: 1,
            alignSelf: "center",
            width: "100%",
            maxWidth: 448,
            justifyContent: "center",
            paddingHorizontal: 20,
            paddingVertical: 24,
          }}
        >
          {user && sessionScope ? (
            <EmailVerificationCard
              key={sessionScope}
              scope={sessionScope}
              email={user.email}
              verified={user.is_verified === true}
              required
              onVerified={refreshAfterVerification}
            />
          ) : (
            <Text
              accessibilityLiveRegion="polite"
              className="text-text-secondary"
            >
              {t("common:status.loading")}
            </Text>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
      {/* The root feedback host is absent while verification gates the app. */}
      {user?.email_verification_required && user.is_verified !== true ? (
        <NativeNoticeHost />
      ) : null}
    </SafeAreaView>
  );
}

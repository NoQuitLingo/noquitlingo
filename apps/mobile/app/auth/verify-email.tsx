import { Pressable, ScrollView, Text } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useI18n } from "@noquitlingo/i18n/react";
import { useAuthStore } from "@noquitlingo/store";
import { EmailVerificationCard } from "../../src/features/settings/EmailVerificationCard";
import { useMobileTheme } from "../../src/theme/mobileThemeContext";

export default function VerifyEmailScreen() {
  const { t } = useI18n();
  const { surfaces } = useMobileTheme();
  const { user, sessionScope, refreshUser, logout } = useAuthStore();
  return (
    <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaces.page}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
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
            onVerified={refreshUser}
          />
        ) : (
          <Text
            accessibilityLiveRegion="polite"
            className="text-text-secondary"
          >
            {t("common:status.loading")}
          </Text>
        )}
        <Pressable
          accessibilityRole="button"
          onPress={() => void logout()}
          className="min-h-11 items-center justify-center"
        >
          <Text className="font-semibold text-text-secondary">
            {t("auth:account.actions.logOut")}
          </Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

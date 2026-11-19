import Constants from "expo-constants";
import { useRouter } from "expo-router";
import { ScrollView, Text, View } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import { useFeedbackCapability } from "@lumoralingo/shared";
import { useAuthStore } from "@lumoralingo/store";
import { HeaderBackButton } from "../../components/ui/HeaderBackButton";
import { MobileTabScreen } from "../../navigation/MobileTabScreen";
import { mobileRoutes } from "../../navigation/routes";
import { SettingsActionButton } from "./ExpoSettingsControls";

export default function AboutSettingsScreen() {
  const { t } = useI18n();
  const router = useRouter();
  const sessionScope = useAuthStore((state) => state.sessionScope);
  const { data: feedback } = useFeedbackCapability(sessionScope);
  const version = Constants.expoConfig?.version;
  const build = Constants.expoGoConfig
    ? null
    : (Constants.platform?.ios?.buildNumber ??
      Constants.platform?.android?.versionCode?.toString());

  return (
    <MobileTabScreen testID="settings-screen-about">
      <ScrollView contentContainerClassName="p-6 pb-12">
        <HeaderBackButton
          accessibilityLabel={t("settings:screen.backToSettings")}
          onPress={() =>
            router.canGoBack()
              ? router.back()
              : router.replace(mobileRoutes.tabSettings() as never)
          }
        />
        <Text
          accessibilityRole="header"
          className="mt-4 mb-6 text-2xl font-serif font-bold text-text-primary"
        >
          {t("settings:screen.categories.about")}
        </Text>
        <View className="mb-6 gap-1">
          <Text className="text-base font-semibold text-text-primary">
            {t("common:appName")}
          </Text>
          {version ? (
            <Text selectable className="text-sm text-text-secondary">
              {t("settings:screen.version", { version })}
            </Text>
          ) : null}
          {build ? (
            <Text selectable className="text-sm text-text-secondary">
              {t("settings:screen.build", { build })}
            </Text>
          ) : null}
        </View>
        {feedback?.enabled ? (
          <SettingsActionButton
            label={t("settings:feedback.entry")}
            onPress={() => router.push("/settings/feedback" as never)}
            variant="secondary"
          />
        ) : null}
      </ScrollView>
    </MobileTabScreen>
  );
}

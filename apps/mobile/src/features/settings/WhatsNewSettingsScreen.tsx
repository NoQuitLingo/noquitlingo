import { useRouter } from "expo-router";
import { Platform, ScrollView, Text, View } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import { readReleaseNotes } from "@lumoralingo/shared/release-notes";

import { HeaderBackButton } from "../../components/ui/HeaderBackButton";
import { MobileTabScreen } from "../../navigation/MobileTabScreen";
import { mobileRoutes } from "../../navigation/routes";

export default function WhatsNewSettingsScreen() {
  const router = useRouter();
  const { locale, t } = useI18n();
  const releases = readReleaseNotes(
    Platform.OS === "ios" ? "ios" : "android",
    locale,
  );

  return (
    <MobileTabScreen testID="settings-screen-whats-new">
      <ScrollView
        className="flex-1 px-6 pt-6"
        contentContainerClassName="pb-12"
      >
        <View className="mb-8">
          <HeaderBackButton
            accessibilityLabel={t("common:actions.back")}
            className="mb-4 -ms-2 self-start"
            onPress={() =>
              router.canGoBack()
                ? router.back()
                : router.replace(mobileRoutes.settingsAbout() as never)
            }
          />
          <Text
            accessibilityRole="header"
            className="text-3xl font-serif font-bold text-text-primary"
          >
            {t("settings:about.whatsNew")}
          </Text>
        </View>
        {releases.length ? (
          <View className="gap-8">
            {releases.map(({ id, version, highlights }) => (
              <View key={id} className="gap-3">
                <Text
                  accessibilityRole="header"
                  className="text-lg font-semibold text-text-primary"
                >
                  {t("settings:screen.version", { version })}
                </Text>
                {highlights.map((highlight) => (
                  <View key={highlight} className="flex-row gap-3">
                    <View className="mt-2.5 h-1.5 w-1.5 rounded-full bg-text-muted" />
                    <Text className="min-w-0 flex-1 text-base leading-6 text-text-secondary">
                      {highlight}
                    </Text>
                  </View>
                ))}
              </View>
            ))}
          </View>
        ) : (
          <Text className="text-base text-text-secondary">
            {t("settings:about.noReleaseNotes")}
          </Text>
        )}
      </ScrollView>
    </MobileTabScreen>
  );
}

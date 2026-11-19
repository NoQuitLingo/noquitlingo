import { useState } from "react";
import Constants from "expo-constants";
import { Image } from "expo-image";
import { useRouter } from "expo-router";
import {
  CircleHelp,
  Copy,
  MessagesSquare,
  NotebookText,
  ScrollText,
} from "lucide-react-native";
import { Clipboard, Platform, ScrollView, Text, View } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import { useFeedbackCapability } from "@lumoralingo/shared";
import { useAuthStore } from "@lumoralingo/store";
import appIcon from "../../../assets/icon.png";
import { ForwardChevronIcon } from "../../components/ui/DirectionalIcons";
import { HeaderBackButton } from "../../components/ui/HeaderBackButton";
import { StyledPressable } from "../../components/ui/StyledPressable";
import { MobileTabScreen } from "../../navigation/MobileTabScreen";
import { mobileRoutes } from "../../navigation/routes";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";

export default function AboutSettingsScreen() {
  const { t } = useI18n();
  const router = useRouter();
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const sessionScope = useAuthStore((state) => state.sessionScope);
  const { data: feedback } = useFeedbackCapability(sessionScope);
  const [copyStatus, setCopyStatus] = useState<
    "copyVersion" | "copied" | "copyFailed"
  >("copyVersion");
  const version = Constants.expoConfig?.version;
  const build = Constants.expoGoConfig
    ? null
    : (Constants.platform?.ios?.buildNumber ??
      Constants.platform?.android?.versionCode?.toString());
  const versionText = version
    ? t("settings:screen.version", { version })
    : null;
  const buildText = build ? t("settings:screen.build", { build }) : null;

  const copyVersion = () => {
    const platform = Platform.OS === "ios" ? "iOS" : "Android";
    try {
      // The pinned RN runtime ships this API. Avoid requiring a new native build.
      Clipboard.setString(
        [`${t("common:appName")} (${platform})`, versionText, buildText]
          .filter(Boolean)
          .join("\n"),
      );
      setCopyStatus("copied");
    } catch {
      setCopyStatus("copyFailed");
    }
  };

  return (
    <MobileTabScreen testID="settings-screen-about">
      <ScrollView
        className="flex-1 px-6 pt-6"
        contentContainerClassName="grow pb-12"
      >
        <View className="mb-8">
          <HeaderBackButton
            accessibilityLabel={t("settings:screen.backToSettings")}
            className="self-start mb-4 -ms-2"
            onPress={() =>
              router.canGoBack()
                ? router.back()
                : router.replace(mobileRoutes.tabSettings() as never)
            }
          />
          <Text
            accessibilityRole="header"
            className="text-text-primary text-3xl font-serif font-bold"
          >
            {t("settings:screen.categories.about")}
          </Text>
        </View>
        <View className="mb-5 flex-row items-center gap-4">
          <Image
            accessible={false}
            source={appIcon}
            contentFit="contain"
            style={themedStyles.appIcon}
          />
          <View className="min-w-0 flex-1 gap-1">
            <Text className="text-lg font-semibold text-text-primary">
              {t("common:appName")}
            </Text>
            {versionText || buildText ? (
              <View className="flex-row flex-wrap items-center gap-x-3">
                <View className="min-w-0 shrink">
                  {versionText ? (
                    <Text selectable className="text-sm text-text-secondary">
                      {versionText}
                    </Text>
                  ) : null}
                  {buildText ? (
                    <Text selectable className="text-sm text-text-secondary">
                      {buildText}
                    </Text>
                  ) : null}
                </View>
                <StyledPressable
                  accessibilityLabel={t("settings:about.copyVersion")}
                  accessibilityRole="button"
                  className="min-h-12 max-w-full flex-row items-center gap-2 rounded-lg px-2"
                  onPress={copyVersion}
                  style={({ pressed }) =>
                    pressed ? themedStyles.actionPressed : undefined
                  }
                >
                  <Copy size={16} color={colors.text.primary} />
                  <Text
                    accessibilityLiveRegion="polite"
                    className="shrink text-sm font-medium text-text-primary"
                  >
                    {t(`settings:about.${copyStatus}`)}
                  </Text>
                </StyledPressable>
              </View>
            ) : null}
          </View>
        </View>
        <View className="pt-4" style={themedStyles.sectionDivider}>
          <Text
            accessibilityRole="header"
            className="mb-1 text-xs font-semibold uppercase tracking-wider text-text-muted"
          >
            {t("settings:about.updatesAndSupport")}
          </Text>
          <StyledPressable
            accessibilityRole="button"
            accessibilityLabel={t("settings:about.whatsNew")}
            className="min-h-14 flex-row items-center gap-3 py-4"
            onPress={() =>
              router.push(mobileRoutes.settingsWhatsNew() as never)
            }
            style={({ pressed }) =>
              pressed ? themedStyles.actionPressed : undefined
            }
          >
            <NotebookText size={20} color={colors.text.muted} />
            <Text className="min-w-0 flex-1 text-base font-medium text-text-primary">
              {t("settings:about.whatsNew")}
            </Text>
            <ForwardChevronIcon size={16} color={colors.text.muted} />
          </StyledPressable>
          <View className="min-h-12 flex-row items-center gap-3 py-3">
            <CircleHelp size={20} color={colors.text.muted} />
            <View className="min-w-0 flex-1 flex-row flex-wrap items-baseline justify-between gap-x-3">
              <Text className="text-base font-medium text-text-secondary">
                {t("settings:about.helpCenter")}
              </Text>
              <Text className="text-xs text-text-muted">
                {t("settings:about.comingSoon")}
              </Text>
            </View>
          </View>
          {feedback?.enabled ? (
            <StyledPressable
              accessibilityRole="button"
              accessibilityLabel={t("settings:feedback.title")}
              className="min-h-14 flex-row items-center gap-3 py-4"
              onPress={() => router.push("/settings/feedback" as never)}
              style={({ pressed }) =>
                pressed ? themedStyles.actionPressed : undefined
              }
            >
              <MessagesSquare size={20} color={colors.text.muted} />
              <Text className="min-w-0 flex-1 text-base font-medium text-text-primary">
                {t("settings:feedback.title")}
              </Text>
              <ForwardChevronIcon size={16} color={colors.text.muted} />
            </StyledPressable>
          ) : null}
        </View>
        <View className="mt-4 pt-4" style={themedStyles.sectionDivider}>
          <Text
            accessibilityRole="header"
            className="mb-1 text-xs font-semibold uppercase tracking-wider text-text-muted"
          >
            {t("settings:about.legalAndCredits")}
          </Text>
          <StyledPressable
            accessibilityRole="button"
            accessibilityLabel={t("settings:about.openSourceLicenses")}
            className="min-h-14 flex-row items-center gap-3 py-4"
            onPress={() =>
              router.push(mobileRoutes.settingsOpenSourceLicenses() as never)
            }
            style={({ pressed }) =>
              pressed ? themedStyles.actionPressed : undefined
            }
          >
            <ScrollText size={20} color={colors.text.muted} />
            <Text className="min-w-0 flex-1 text-base font-medium text-text-primary">
              {t("settings:about.openSourceLicenses")}
            </Text>
            <ForwardChevronIcon size={16} color={colors.text.muted} />
          </StyledPressable>
        </View>
        <View className="mt-auto flex-row flex-wrap items-baseline justify-center gap-x-2 pt-10">
          <Text className="text-center text-sm text-text-muted">
            {t("settings:about.termsOfUse")}
          </Text>
          <Text aria-hidden className="text-sm text-text-muted">
            ·
          </Text>
          <Text className="text-center text-sm text-text-muted">
            {t("settings:about.privacyPolicy")}
          </Text>
        </View>
      </ScrollView>
    </MobileTabScreen>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  appIcon: { width: 48, height: 48, borderRadius: 12 },
  sectionDivider: { borderTopWidth: 1, borderTopColor: colors.border.subtle },
  actionPressed: { backgroundColor: colors.action.ghostBgHover },
}));

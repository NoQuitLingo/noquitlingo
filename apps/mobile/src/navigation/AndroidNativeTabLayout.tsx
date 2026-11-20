import { useI18n } from "@lumoralingo/i18n/react";
import { NativeTabs } from "expo-router/unstable-native-tabs";

import { useMobileTheme } from "../theme/mobileThemeContext";
import { rgbaToken } from "../styles/tokens";
import { useMobileContentUploadSnapshot } from "../features/content-upload/MobileContentUploadProvider";
import { useIsHomeSetupVisible } from "../features/nav/useHomeSetup";

export default function AndroidNativeTabLayout() {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const setupVisible = useIsHomeSetupVisible();
  const uploads = useMobileContentUploadSnapshot();
  const libraryLabel = uploads.isActive
    ? t("sources:uploads.mobile.tabUploading")
    : uploads.failedCount > 0
      ? t("sources:uploads.mobile.tabAttention")
      : t("navigation:tabs.library");

  return (
    <NativeTabs
      backBehavior="history"
      hidden={setupVisible}
      backgroundColor={colors.surface.canvas}
      iconColor={{
        default: colors.text.secondary,
        selected: colors.text.primary,
      }}
      tintColor={colors.text.primary}
      indicatorColor={rgbaToken(colors.action.primaryBgRgb, 0.1)}
      rippleColor={rgbaToken(colors.action.primaryBgRgb, 0.06)}
      labelVisibilityMode="labeled"
      labelStyle={{
        default: {
          color: colors.text.secondary,
          fontFamily: "Inter",
          fontSize: 11,
          fontWeight: "500",
        },
        selected: {
          color: colors.text.primary,
          fontFamily: "Inter",
          fontSize: 11,
          fontWeight: "600",
        },
      }}
    >
      <NativeTabs.Trigger name="nav" testID="mobile-tab-home">
        <NativeTabs.Trigger.Icon md="home" />
        <NativeTabs.Trigger.Label>
          {t("navigation:tabs.home")}
        </NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger
        name="library"
        testID="mobile-tab-library"
        accessibilityLabel={libraryLabel}
      >
        <NativeTabs.Trigger.Icon md="menu_book" />
        {uploads.failedCount > 0 ? (
          <NativeTabs.Trigger.Badge>!</NativeTabs.Trigger.Badge>
        ) : null}
        <NativeTabs.Trigger.Label>
          {t("navigation:tabs.library")}
        </NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="podcast" testID="mobile-tab-podcast">
        <NativeTabs.Trigger.Icon md="headphones" />
        <NativeTabs.Trigger.Label>
          {t("navigation:tabs.podcast")}
        </NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="index" testID="mobile-tab-review">
        <NativeTabs.Trigger.Icon md="layers" />
        <NativeTabs.Trigger.Label>
          {t("navigation:tabs.review")}
        </NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="stats" testID="mobile-tab-stats">
        <NativeTabs.Trigger.Icon md="bar_chart" />
        <NativeTabs.Trigger.Label>
          {t("navigation:tabs.stats")}
        </NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="settings" hidden />
    </NativeTabs>
  );
}

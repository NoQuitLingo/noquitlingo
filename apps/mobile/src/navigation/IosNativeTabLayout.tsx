import { NativeTabs } from "expo-router/unstable-native-tabs";
import { useI18n } from "@lumoralingo/i18n/react";

import { useMobileContentUploadSnapshot } from "../features/content-upload/MobileContentUploadProvider";
import { useIsHomeSetupVisible } from "../features/nav/useHomeSetup";
import { useMobileTheme } from "../theme/mobileThemeContext";
import { iosTabIconMotion } from "./iosTabIconMotion";

export default function IosNativeTabLayout() {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const setupVisible = useIsHomeSetupVisible();
  const { isActive, failedCount } = useMobileContentUploadSnapshot();
  const libraryAccessibilityLabel = isActive
    ? t("sources:uploads.mobile.tabUploading")
    : failedCount > 0
      ? t("sources:uploads.mobile.tabAttention")
      : t("navigation:tabs.library");

  // Keep the native material and automatic ScrollView insets owned by iOS.
  return (
    <NativeTabs tintColor={colors.text.primary} hidden={setupVisible}>
      <NativeTabs.Trigger
        name="nav"
        testID="mobile-tab-home"
        unstable_nativeProps={iosTabIconMotion("home")}
      >
        <NativeTabs.Trigger.Icon
          sf={{ default: "house", selected: "house.fill" }}
        />
        <NativeTabs.Trigger.Label>
          {t("navigation:tabs.home")}
        </NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger
        name="library"
        testID="mobile-tab-library"
        unstable_nativeProps={iosTabIconMotion("library")}
        accessibilityLabel={libraryAccessibilityLabel}
      >
        <NativeTabs.Trigger.Icon
          sf={{ default: "books.vertical", selected: "books.vertical.fill" }}
        />
        <NativeTabs.Trigger.Label>
          {t("navigation:tabs.library")}
        </NativeTabs.Trigger.Label>
        {failedCount > 0 ? (
          <NativeTabs.Trigger.Badge>!</NativeTabs.Trigger.Badge>
        ) : null}
      </NativeTabs.Trigger>
      <NativeTabs.Trigger
        name="podcast"
        testID="mobile-tab-podcast"
        unstable_nativeProps={iosTabIconMotion("podcast")}
      >
        <NativeTabs.Trigger.Icon sf="headphones" />
        <NativeTabs.Trigger.Label>
          {t("navigation:tabs.podcast")}
        </NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger
        name="index"
        testID="mobile-tab-review"
        unstable_nativeProps={iosTabIconMotion("review")}
      >
        <NativeTabs.Trigger.Icon
          sf={{ default: "rectangle.stack", selected: "rectangle.stack.fill" }}
        />
        <NativeTabs.Trigger.Label>
          {t("navigation:tabs.review")}
        </NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger
        name="stats"
        testID="mobile-tab-stats"
        unstable_nativeProps={iosTabIconMotion("stats")}
      >
        <NativeTabs.Trigger.Icon
          sf={{ default: "chart.bar", selected: "chart.bar.fill" }}
        />
        <NativeTabs.Trigger.Label>
          {t("navigation:tabs.stats")}
        </NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="settings" hidden />
    </NativeTabs>
  );
}

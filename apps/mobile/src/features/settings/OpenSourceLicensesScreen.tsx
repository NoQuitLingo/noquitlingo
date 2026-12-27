import { useState } from "react";
import { useRouter } from "expo-router";
import { ChevronDown, ChevronUp } from "lucide-react-native";
import { Platform, ScrollView, Text, View } from "react-native";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  readThirdPartyNotices,
  type LicenseNotice,
} from "@noquitlingo/shared/open-source-licenses";

import { HeaderBackButton } from "../../components/ui/HeaderBackButton";
import { StyledPressable } from "../../components/ui/StyledPressable";
import { MobileTabScreen } from "../../navigation/MobileTabScreen";
import { mobileRoutes } from "../../navigation/routes";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";

function NoticeRow({ notice }: { notice: LicenseNotice }) {
  const [expanded, setExpanded] = useState(false);
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const Chevron = expanded ? ChevronUp : ChevronDown;

  return (
    <View>
      <StyledPressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        className="min-h-14 flex-row items-center gap-3 py-3"
        onPress={() => setExpanded((open) => !open)}
        style={({ pressed }) => (pressed ? themedStyles.rowPressed : undefined)}
      >
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className="text-base font-medium text-text-primary">
            {notice.name}
          </Text>
          <Text className="text-sm text-text-secondary">{notice.credit}</Text>
        </View>
        <Chevron accessible={false} size={16} color={colors.text.muted} />
      </StyledPressable>
      {expanded ? (
        <Text
          selectable
          accessibilityLanguage="en"
          className="pb-4 text-sm leading-6 text-text-secondary"
          style={themedStyles.noticeText}
        >
          {notice.text}
        </Text>
      ) : null}
    </View>
  );
}

export default function OpenSourceLicensesScreen() {
  const router = useRouter();
  const { t } = useI18n();
  const client =
    Platform.OS === "ios" || Platform.OS === "android" ? Platform.OS : "web";
  const notices = readThirdPartyNotices(client);

  return (
    <MobileTabScreen testID="settings-screen-open-source-licenses">
      <ScrollView
        className="flex-1 px-6 pt-6"
        contentContainerClassName="pb-12"
      >
        <View className="mb-6">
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
            {t("settings:about.openSourceLicenses")}
          </Text>
        </View>
        <Text
          accessibilityRole="header"
          className="mb-1 text-xs font-semibold uppercase tracking-wider text-text-muted"
        >
          {t("settings:about.selectedThirdPartyNotices")}
        </Text>
        {notices.map((notice) => (
          <NoticeRow key={notice.name} notice={notice} />
        ))}
      </ScrollView>
    </MobileTabScreen>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  noticeText: { direction: "ltr", writingDirection: "ltr" },
  rowPressed: { backgroundColor: colors.action.ghostBgHover },
}));

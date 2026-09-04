import {
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import {
  formatPodcastImportSummary,
  getPodcastFeedHost,
  getPodcastImportIssueLabel,
  getPodcastImportIssueMessage,
} from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
import { X } from "lucide-react-native";

import type { PodcastSubscriptionImportReport } from "./podcastSubscriptionImportFlow";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";

interface PodcastImportReportSurfaceProps {
  report: PodcastSubscriptionImportReport;
  onClose: () => void;
}

export function PodcastImportReportSurface({
  report,
  onClose,
}: PodcastImportReportSurfaceProps) {
  const { colors, nativeWindFallbacks } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const { formatter, t } = useI18n();
  return (
    <View className="flex-1 bg-surface-card">
      <View
        className="flex-row items-center justify-between border-b border-border-default px-4 py-3"
        style={themedStyles.headerBorder}
      >
        <Text
          accessibilityRole="header"
          className="text-text-primary text-base font-bold"
        >
          {t("podcast:import.resultsTitle")}
        </Text>
        <TouchableOpacity
          accessibilityLabel={t("podcast:import.closeResults")}
          accessibilityRole="button"
          className="-mr-2 p-2"
          onPress={onClose}
        >
          <X size={16} color={colors.text.muted} />
        </TouchableOpacity>
      </View>

      <ScrollView className="flex-1 px-4 py-3">
        <Text className="text-text-secondary text-sm">
          {formatPodcastImportSummary(report, { formatter, t })}
        </Text>

        {report.failed > 0 ? (
          <View className="mt-3">
            <Text
              accessibilityLiveRegion="polite"
              accessibilityRole="alert"
              className="mb-3 text-text-muted text-xs leading-5"
            >
              {t("podcast:import.partialMessage")}
            </Text>
            {(report.errors || []).map((issue, index) => {
              const feedHost = getPodcastFeedHost(issue.rss_url);
              const issueLabel = getPodcastImportIssueLabel(
                issue.title,
                t("podcast:import.issueLabel"),
              );
              return (
                <View
                  key={`${feedHost ?? issueLabel}-${index}`}
                  className="mb-2 rounded-xl border p-3"
                  style={nativeWindFallbacks.warningSoft}
                >
                  <Text
                    className="text-text-primary text-sm font-semibold"
                    numberOfLines={1}
                  >
                    {issueLabel}
                  </Text>
                  {feedHost ? (
                    <Text
                      className="mt-1 text-text-muted text-xs"
                      numberOfLines={1}
                    >
                      {feedHost}
                    </Text>
                  ) : null}
                  <Text className="mt-1 text-text-secondary text-xs leading-5">
                    {getPodcastImportIssueMessage(issue.error, t)}
                  </Text>
                </View>
              );
            })}
          </View>
        ) : (
          <Text
            accessibilityLiveRegion="polite"
            className="mt-3 text-text-muted text-xs"
          >
            {t("podcast:import.readyMessage")}
          </Text>
        )}
      </ScrollView>

      <View
        className="border-t border-border-default px-4 py-3"
        style={themedStyles.footerBorder}
      >
        <TouchableOpacity
          accessibilityRole="button"
          onPress={onClose}
          className="items-center rounded-lg border border-border-default bg-surface-raised py-2"
          style={themedStyles.closeButton}
        >
          <Text className="text-text-primary text-xs font-semibold uppercase">
            {t("common:actions.close")}
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  closeButton: {
    backgroundColor: colors.surface.raised,
    borderColor: colors.border.default,
    borderWidth: 1,
  },
  footerBorder: {
    borderTopColor: colors.border.default,
  },
  headerBorder: {
    borderBottomColor: colors.border.default,
  },
}));

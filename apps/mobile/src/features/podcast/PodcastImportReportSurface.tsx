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
          Subscription import results
        </Text>
        <TouchableOpacity
          accessibilityLabel="Close subscription import results"
          accessibilityRole="button"
          className="-mr-2 p-2"
          onPress={onClose}
        >
          <X size={16} color={colors.text.muted} />
        </TouchableOpacity>
      </View>

      <ScrollView className="flex-1 px-4 py-3">
        <Text className="text-text-secondary text-sm">
          {formatPodcastImportSummary(report)}
        </Text>

        {report.failed > 0 ? (
          <View className="mt-3">
            <Text
              accessibilityLiveRegion="polite"
              accessibilityRole="alert"
              className="mb-3 text-text-muted text-xs leading-5"
            >
              Some subscriptions couldn't be imported. Your existing
              subscriptions were kept.
            </Text>
            {(report.errors || []).map((issue, index) => {
              const feedHost = getPodcastFeedHost(issue.rss_url);
              const issueLabel = getPodcastImportIssueLabel(issue.title);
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
                    {getPodcastImportIssueMessage(issue.error)}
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
            Your subscriptions are ready.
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
            Close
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

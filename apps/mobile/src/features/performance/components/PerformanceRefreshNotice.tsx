import { Text, TouchableOpacity, View } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";

import { useMobileTheme } from "../../../theme/mobileThemeContext";

export function PerformanceRefreshNotice({
  kind,
  showingSavedData,
  onRetry,
}: {
  kind: "summary" | "details";
  showingSavedData: boolean;
  onRetry: () => void;
}) {
  const { t } = useI18n();
  const { nativeWindFallbacks } = useMobileTheme();
  const isSummaryFailure = kind === "summary";
  return (
    <View
      accessibilityLiveRegion="polite"
      className="mb-6 rounded-xl border border-border-default bg-surface-card p-4"
      style={nativeWindFallbacks.borderDefault}
    >
      <Text
        accessibilityRole="alert"
        className="font-semibold text-text-primary"
      >
        {t(
          isSummaryFailure
            ? "learning:performance.errors.unavailableTitle"
            : "learning:performance.errors.detailsTitle",
        )}
      </Text>
      <Text className="mt-1 text-sm leading-5 text-text-muted">
        {t(
          isSummaryFailure
            ? "learning:performance.errors.unavailableMessage"
            : "learning:performance.errors.detailsMessage",
        )}
      </Text>
      {showingSavedData ? (
        <Text className="mt-1 text-sm text-text-muted">
          {t("learning:performance.errors.previousShown")}
        </Text>
      ) : null}
      <TouchableOpacity
        accessibilityRole="button"
        className="mt-3 self-start rounded-lg bg-action-primary-bg px-4 py-2"
        onPress={onRetry}
      >
        <Text className="text-sm font-semibold text-text-inverse">
          {t("learning:performance.actions.retry")}
        </Text>
      </TouchableOpacity>
    </View>
  );
}

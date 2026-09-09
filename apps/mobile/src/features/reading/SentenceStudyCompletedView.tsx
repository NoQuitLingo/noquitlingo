import { View, Text, TouchableOpacity, ActivityIndicator } from "react-native";
import { CheckCircle } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import type { SentenceStudyCompletionState } from "@lumoralingo/shared";
import { useMobileTheme } from "../../theme/mobileThemeContext";

export function SentenceStudyCompletedView({
  completion,
  onRetry,
  onFinish,
}: {
  completion: SentenceStudyCompletionState;
  onRetry: () => void;
  onFinish: () => void;
}) {
  const { colors, nativeWindFallbacks } = useMobileTheme();
  const { t, formatter } = useI18n();
  return (
    <View className="flex-1 p-6 items-center justify-center">
      <CheckCircle size={64} color={colors.text.primary} />
      <Text className="text-2xl font-serif font-bold text-text-primary mt-6 mb-2">
        {t("learning:sentenceStudy.completed.headline")}
      </Text>
      {completion.status === "ready" ? (
        <View className="flex-row gap-4 mt-8 w-full">
          <View
            className="flex-1 bg-surface-card p-4 rounded-xl items-center border border-border-default"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text
              testID="study-summary-clear-count"
              className="text-3xl font-mono font-bold text-action-primary-bg"
            >
              {formatter.formatNumber(completion.data.clear_count)}
            </Text>
            <Text className="text-text-muted text-xs uppercase mt-1">
              {t("learning:sentenceStudy.completed.clear")}
            </Text>
          </View>
          <View
            className="flex-1 bg-surface-card p-4 rounded-xl items-center border border-border-default"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text
              testID="study-summary-unclear-count"
              className="text-3xl font-mono font-bold text-status-warning-fg"
            >
              {formatter.formatNumber(completion.data.unclear_sentences.length)}
            </Text>
            <Text className="text-text-muted text-xs uppercase mt-1">
              {t("learning:sentenceStudy.completed.unclear")}
            </Text>
          </View>
        </View>
      ) : completion.status === "error" ? (
        <View className="items-center gap-4 mt-8">
          <Text
            accessibilityRole="alert"
            className="text-text-primary text-center"
          >
            {t("learning:sentenceStudy.errors.summaryUnavailableMessage")}
          </Text>
          <TouchableOpacity
            accessible
            accessibilityRole="button"
            accessibilityLabel={t("common:actions.retry")}
            onPress={onRetry}
            className="bg-action-primary-bg px-6 py-3 rounded-xl"
          >
            <Text className="text-action-primary-fg">
              {t("common:actions.retry")}
            </Text>
          </TouchableOpacity>
        </View>
      ) : (
        <View className="items-center gap-4 mt-8">
          <ActivityIndicator color={colors.text.primary} />
          <Text className="text-text-primary">
            {t("common:status.loading")}
          </Text>
        </View>
      )}
      <TouchableOpacity
        accessible
        accessibilityRole="button"
        accessibilityLabel={t(
          "learning:sentenceStudy.completed.returnToSources",
        )}
        className="bg-surface-raised w-full py-4 rounded-full mt-12 items-center border border-border-default"
        style={nativeWindFallbacks.borderDefault}
        onPress={onFinish}
      >
        <Text className="text-text-primary font-bold">
          {t("learning:sentenceStudy.completed.returnToSources")}
        </Text>
      </TouchableOpacity>
    </View>
  );
}

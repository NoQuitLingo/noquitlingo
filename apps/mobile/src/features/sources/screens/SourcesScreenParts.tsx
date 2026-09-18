import { ActivityIndicator, Pressable, Text, View } from "react-native";
import {
  AlertTriangle,
  CheckCircle2,
  FileUp,
  RefreshCw,
} from "lucide-react-native";
import { isMessageDescriptor, type MessageDescriptor } from "@lumoralingo/i18n";
import type { ContentUploadQueueSnapshot } from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";

import { styles } from "./SourcesScreen.styles";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { BackChevronIcon } from "../../../components/ui/DirectionalIcons";

export function LoadingSourcesCard() {
  const themedStyles = useThemedStyles(styles);
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  return (
    <View
      style={themedStyles.foregroundLayer}
      className="items-center justify-center px-4"
    >
      <View
        style={themedStyles.glassCard}
        className="w-full px-6 py-8 items-center"
      >
        <ActivityIndicator size="large" color={colors.text.primary} />
        <Text className="mt-4 text-text-primary text-base font-semibold">
          {t("sources:library.loading.sources")}
        </Text>
        <Text className="mt-1 text-center text-sm text-text-muted">
          {t("sources:library.loading.sourcesDescription")}
        </Text>
      </View>
    </View>
  );
}

export function SourcesBackButton({ onPress }: { onPress: () => void }) {
  const themedStyles = useThemedStyles(styles);
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      className="self-start mb-4 rounded-full border px-3 py-2 flex-row items-center"
      style={themedStyles.neutralBorderSurface}
    >
      <BackChevronIcon color={colors.text.secondary} size={16} />
      <Text className="ms-1.5 text-text-secondary text-xs font-semibold uppercase tracking-wide">
        {t("common:actions.back")}
      </Text>
    </Pressable>
  );
}

export function SourcesPageTitle({
  isRefreshPending,
  isUploadPending,
  onRefresh,
  onUpload,
}: {
  isRefreshPending: boolean;
  isUploadPending: boolean;
  onRefresh: () => void;
  onUpload: () => void;
}) {
  const themedStyles = useThemedStyles(styles);
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  return (
    <View className="mb-4 flex-row items-start justify-between gap-3">
      <View className="flex-1">
        <Text className="text-3xl font-serif font-bold text-text-primary">
          {t("sources:library.title")}
        </Text>
        <Text className="mt-2 text-sm leading-5 text-text-muted">
          {t("sources:library.subtitle")}
        </Text>
      </View>
      <View style={themedStyles.titleActions}>
        <Pressable
          accessibilityLabel={t("sources:uploads.actions.chooseFiles")}
          accessibilityRole="button"
          onPress={onUpload}
          style={themedStyles.uploadIconButton}
        >
          {isUploadPending ? (
            <ActivityIndicator color={colors.action.primaryBg} size="small" />
          ) : (
            <FileUp color={colors.text.primary} size={18} />
          )}
        </Pressable>
        <Pressable
          accessibilityLabel={t("sources:library.actions.refresh")}
          accessibilityRole="button"
          disabled={isRefreshPending}
          onPress={onRefresh}
          style={[
            themedStyles.refreshIconButton,
            isRefreshPending ? themedStyles.disabledControl : undefined,
          ]}
        >
          <RefreshCw color={colors.text.inverse} size={18} />
        </Pressable>
      </View>
    </View>
  );
}

export function SourcesUploadStatus({
  onChooseFiles,
  onDismiss,
  onRetryAll,
  snapshot,
}: {
  onChooseFiles: () => void;
  onDismiss: () => void;
  onRetryAll: () => void;
  snapshot: ContentUploadQueueSnapshot;
}) {
  const themedStyles = useThemedStyles(styles);
  const { colors } = useMobileTheme();
  const { formatter, t } = useI18n();
  if (snapshot.totalCount === 0) return null;

  const activeItem = snapshot.items.find(
    (item) =>
      item.phase !== "ready" &&
      item.phase !== "failed" &&
      item.phase !== "removed",
  );
  const failedItems = snapshot.items.filter(
    (item) => item.phase === "failed" || item.phase === "removed",
  );
  const hasRetryableFailure = failedItems.some((item) => item.retryable);
  const displayItem = activeItem ?? failedItems[0];
  const title = snapshot.isActive
    ? t("sources:uploads.progress.activeTitle")
    : snapshot.failedCount > 0
      ? t("sources:uploads.progress.attentionTitle")
      : t("sources:uploads.progress.completeTitle");
  const summary = t("sources:uploads.progress.summary", {
    finished: formatter.formatNumber(snapshot.finishedCount),
    total: formatter.formatNumber(snapshot.totalCount),
  });

  return (
    <View
      accessibilityLiveRegion="polite"
      style={themedStyles.uploadStatusCard}
    >
      <View style={themedStyles.uploadStatusRow}>
        <View style={themedStyles.uploadStatusIcon}>
          {snapshot.isActive ? (
            <ActivityIndicator color={colors.action.primaryBg} size="small" />
          ) : snapshot.failedCount > 0 ? (
            <AlertTriangle color={colors.status.error} size={18} />
          ) : (
            <CheckCircle2 color={colors.status.success} size={18} />
          )}
        </View>
        <View style={themedStyles.uploadStatusTextBlock}>
          <Text style={themedStyles.uploadStatusTitle}>{title}</Text>
          <Text style={themedStyles.uploadStatusSummary}>{summary}</Text>
          {displayItem ? (
            <Text numberOfLines={1} style={themedStyles.uploadStatusFilename}>
              {displayItem.name}
            </Text>
          ) : null}
          {!snapshot.isActive && failedItems.length > 0 ? (
            <Text style={themedStyles.uploadStatusFailure}>
              {t("sources:uploads.errors.defaultMessage")}
            </Text>
          ) : null}
        </View>
      </View>
      {!snapshot.isActive ? (
        <View style={themedStyles.uploadStatusActions}>
          {hasRetryableFailure ? (
            <Pressable
              accessibilityRole="button"
              onPress={onRetryAll}
              style={themedStyles.uploadStatusPrimaryAction}
            >
              <Text style={themedStyles.uploadStatusPrimaryActionText}>
                {t("sources:uploads.actions.retryAll")}
              </Text>
            </Pressable>
          ) : snapshot.failedCount > 0 ? (
            <Pressable
              accessibilityRole="button"
              onPress={onChooseFiles}
              style={themedStyles.uploadStatusPrimaryAction}
            >
              <Text style={themedStyles.uploadStatusPrimaryActionText}>
                {t("sources:uploads.actions.chooseAnother")}
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityLabel={t("sources:uploads.actions.dismiss")}
            accessibilityRole="button"
            onPress={onDismiss}
            style={themedStyles.uploadStatusSecondaryAction}
          >
            <Text style={themedStyles.uploadStatusSecondaryActionText}>
              {t("common:actions.close")}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

export function SourcesMessageBanner({
  message,
  onRetry,
}: {
  message: MessageDescriptor | string | null;
  onRetry?: () => void;
}) {
  const themedStyles = useThemedStyles(styles);
  const { formatMessage, t } = useI18n();
  if (!message) return null;
  const displayMessage = isMessageDescriptor(message)
    ? formatMessage(message)
    : message;
  return (
    <View style={themedStyles.infoBanner} className="mb-4 px-4 py-3">
      <Text className="text-sm leading-6 text-text-muted">
        {displayMessage}
      </Text>
      {onRetry ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("common:actions.retry")}
          onPress={onRetry}
          className="py-2"
        >
          <Text className="text-sm font-semibold text-text-primary">
            {t("common:actions.retry")}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function EmptySourcesPrompt() {
  const themedStyles = useThemedStyles(styles);
  const { t } = useI18n();
  return (
    <View style={themedStyles.emptyCard} className="px-5 py-6">
      <Text className="text-lg font-semibold text-text-primary">
        {t("sources:library.empty.sourcesTitle")}
      </Text>
      <Text className="mt-2 text-sm leading-6 text-text-muted">
        {t("sources:library.empty.sourcesMessage")}
      </Text>
    </View>
  );
}

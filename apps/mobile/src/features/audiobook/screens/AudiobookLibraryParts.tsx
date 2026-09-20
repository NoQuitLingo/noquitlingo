import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { BookOpen, FileUp, Headphones, Rss } from "lucide-react-native";
import type { AudiobookLibraryItem } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";

import { rgbaToken } from "../../../styles/tokens";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";

type AudiobookLibraryContentProps = {
  books: AudiobookLibraryItem[];
  onAddFile?: () => void;
  onSubscribe?: () => void;
  onOpenBook: (bookId: string) => void;
  refreshing?: boolean;
  onRefresh?: () => void;
};

export function AudiobookLibraryLoadingState() {
  const { surfaces, colors } = useMobileTheme();
  return (
    <View
      className="flex-1 justify-center items-center bg-surface-canvas"
      style={surfaces.page}
    >
      <ActivityIndicator color={colors.text.primary} size="large" />
    </View>
  );
}

export function AudiobookLibraryErrorState({
  onRetry,
}: {
  onRetry?: () => void;
}) {
  const { t } = useI18n();
  const { nativeWindFallbacks, surfaces } = useMobileTheme();
  return (
    <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaces.page}>
      <View className="flex-1 justify-center items-center px-6">
        <Text className="text-action-destructive-bg text-center font-bold mb-2">
          {t("content:audiobook.failedToLoad")}
        </Text>
        <Text className="text-text-muted text-center text-sm">
          {t("content:audiobook.checkConnection")}
        </Text>
        {onRetry ? (
          <TouchableOpacity
            accessibilityRole="button"
            className="mt-4 rounded-lg border border-border-default px-4 py-3"
            style={nativeWindFallbacks.borderDefault}
            onPress={onRetry}
          >
            <Text className="text-text-primary font-semibold">
              {t("common:actions.retry")}
            </Text>
          </TouchableOpacity>
        ) : null}
      </View>
    </SafeAreaView>
  );
}

export function AudiobookLibraryContent({
  books,
  onAddFile,
  onSubscribe,
  onOpenBook,
  refreshing = false,
  onRefresh,
}: AudiobookLibraryContentProps) {
  const { t } = useI18n();
  const { surfaces, colors } = useMobileTheme();
  const themedAudiobookLibraryStyles = useThemedStyles(audiobookLibraryStyles);
  return (
    <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaces.page}>
      <View className="flex-1 px-4 pt-4">
        <View style={themedAudiobookLibraryStyles.header}>
          <Text className="text-text-primary text-2xl font-bold font-serif">
            {t("content:audiobook.title")}
          </Text>
          <View style={themedAudiobookLibraryStyles.headerActions}>
            {onSubscribe ? (
              <Pressable
                accessibilityLabel={t("content:audiobook.rss.subscribe")}
                accessibilityRole="button"
                onPress={onSubscribe}
                style={themedAudiobookLibraryStyles.iconButton}
              >
                <Rss size={17} color={colors.text.primary} />
              </Pressable>
            ) : null}
            {onAddFile ? (
              <Pressable
                accessibilityLabel={t("content:audiobook.addFile")}
                accessibilityRole="button"
                onPress={onAddFile}
                style={themedAudiobookLibraryStyles.addButton}
              >
                <FileUp size={16} color={colors.text.primary} />
                <Text style={themedAudiobookLibraryStyles.addButtonText}>
                  {t("content:audiobook.addFile")}
                </Text>
              </Pressable>
            ) : null}
          </View>
        </View>

        <FlatList
          data={books}
          refreshing={refreshing}
          onRefresh={onRefresh}
          keyExtractor={(item) => item.id}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={themedAudiobookLibraryStyles.listContent}
          renderItem={({ item }: { item: AudiobookLibraryItem }) => (
            <AudiobookLibraryCard
              item={item}
              onPress={() => onOpenBook(item.id)}
            />
          )}
          ListEmptyComponent={
            <AudiobookLibraryEmptyState onAddFile={onAddFile} />
          }
        />
      </View>
    </SafeAreaView>
  );
}

export function AudiobookLibraryCard({
  item,
  onPress,
}: {
  item: AudiobookLibraryItem;
  onPress: () => void;
}) {
  const { formatter, t } = useI18n();
  const { nativeWindFallbacks, colors } = useMobileTheme();
  const themedAudiobookLibraryStyles = useThemedStyles(audiobookLibraryStyles);
  const trackCount = item.track_count || 0;
  return (
    <Pressable
      accessibilityLabel={t("content:audiobook.openBookA11y", {
        title: item.title,
      })}
      accessibilityRole="button"
      className="bg-surface-card p-4 rounded-xl border border-border-default mb-3"
      style={[
        nativeWindFallbacks.borderDefault,
        themedAudiobookLibraryStyles.card,
      ]}
      onPress={onPress}
    >
      <View className="flex-row items-start">
        <View
          className="w-12 h-12 rounded-xl items-center justify-center mr-3"
          style={themedAudiobookLibraryStyles.iconTile}
        >
          <Headphones size={20} color={colors.text.primary} />
        </View>
        <View className="flex-1">
          <Text
            className="text-text-primary text-base font-bold"
            numberOfLines={2}
          >
            {item.title}
          </Text>
          {!!item.author && (
            <Text className="text-text-muted text-xs mt-1">
              {t("content:audiobook.byAuthor", { author: item.author })}
            </Text>
          )}
          <View className="flex-row mt-2">
            {!!item.has_subtitles && (
              <View
                className="px-2 py-1 rounded-full mr-2"
                style={themedAudiobookLibraryStyles.subtitleBadge}
              >
                <Text className="text-action-info-bg text-[10px] font-bold">
                  {t("content:audiobook.subtitles")}
                </Text>
              </View>
            )}
            {trackCount > 1 && (
              <View
                className="px-2 py-1 rounded-full"
                style={themedAudiobookLibraryStyles.trackBadge}
              >
                <Text className="text-action-primary-bg text-[10px] font-bold">
                  {t("content:audiobook.trackCount", {
                    count: trackCount,
                    formattedCount: formatter.formatNumber(trackCount),
                  })}
                </Text>
              </View>
            )}
          </View>
        </View>
      </View>
    </Pressable>
  );
}

export function AudiobookLibraryEmptyState({
  onAddFile,
}: {
  onAddFile?: () => void;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const themedAudiobookLibraryStyles = useThemedStyles(audiobookLibraryStyles);
  return (
    <View className="items-center py-20">
      <BookOpen size={48} color={colors.text.muted} />
      <Text className="text-text-muted mt-4">
        {t("content:audiobook.emptyFound")}
      </Text>
      {onAddFile ? (
        <Pressable
          accessibilityRole="button"
          onPress={onAddFile}
          style={themedAudiobookLibraryStyles.emptyAddButton}
        >
          <Text style={themedAudiobookLibraryStyles.emptyAddButtonText}>
            {t("content:audiobook.addFile")}
          </Text>
        </Pressable>
      ) : null}
      <Text className="mt-3 text-center text-xs text-text-muted">
        {t("sources:uploads.selection.audiobookFormats")}
      </Text>
    </View>
  );
}

const audiobookLibraryStyles = createThemedStyles(({ colors }) => ({
  addButton: {
    alignItems: "center",
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    gap: 6,
    minHeight: 44,
    paddingHorizontal: 12,
  },
  addButtonText: {
    color: colors.text.primary,
    fontSize: 12,
    fontWeight: "700",
  },
  card: {
    backgroundColor: colors.surface.card,
  },
  emptyAddButton: {
    backgroundColor: colors.action.primaryBg,
    borderRadius: 999,
    marginTop: 20,
    minHeight: 44,
    paddingHorizontal: 18,
    paddingVertical: 12,
  },
  emptyAddButtonText: {
    color: colors.action.primaryFg,
    fontSize: 14,
    fontWeight: "700",
  },
  header: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 24,
  },
  headerActions: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
  },
  iconButton: {
    alignItems: "center",
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    height: 44,
    justifyContent: "center",
    width: 44,
  },
  iconTile: {
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.15),
  },
  listContent: {
    paddingBottom: 110,
  },
  subtitleBadge: {
    backgroundColor: rgbaToken(colors.action.infoBgRgb, 0.2),
  },
  trackBadge: {
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.2),
  },
}));

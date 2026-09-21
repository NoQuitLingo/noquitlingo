import { memo, useEffect, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  BookOpen,
  Headphones,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react-native";
import type { AudiobookLibraryItem } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";

import { CachedCoverImage } from "../../../components/CachedCoverImage";
import { LibraryCategoryNav } from "../../../components/library/LibraryCategoryNav";
import { StyledPressable } from "../../../components/ui/StyledPressable";
import { SourcesBackButton } from "../../sources/screens/SourcesScreenParts";
import { resolveSourceListCoverUrl } from "../../sources/sourceCoverUrl";
import { rgbaToken } from "../../../styles/tokens";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";

type AudiobookLibraryContentProps = {
  books: AudiobookLibraryItem[];
  menuBookId?: string | null;
  onAddAudiobook?: () => void;
  onBack?: () => void;
  onOpenBook: (book: AudiobookLibraryItem) => void;
  onPlayBook: (book: AudiobookLibraryItem) => void;
  onRefresh?: () => void;
  onRequestUnsubscribe?: (book: AudiobookLibraryItem) => void;
  onToggleMenu?: (bookId: string | null) => void;
  playingBookId?: string | null;
  refreshing?: boolean;
  resolvingBookId?: string | null;
};

export function AudiobookLibraryLoadingState() {
  const { surfaces, colors } = useMobileTheme();
  const styles = useThemedStyles(audiobookLibraryStyles);
  const { t } = useI18n();
  return (
    <SafeAreaView style={[surfaces.page, styles.page]}>
      <LibraryCategoryNav activeCategory="audiobooks" />
      <View style={styles.loadingHeader}>
        <View style={[styles.loadingLine, styles.loadingTitle]} />
        <View style={[styles.loadingLine, styles.loadingAction]} />
      </View>
      <View
        accessibilityRole="progressbar"
        accessibilityLabel={t("common:status.loading")}
        style={styles.loadingGrid}
      >
        {Array.from({ length: 4 }, (_, index) => (
          <View key={index} style={styles.loadingCell}>
            <View style={styles.loadingCover} />
            <View style={styles.loadingLine} />
            <View style={[styles.loadingLine, styles.loadingMetadata]} />
          </View>
        ))}
        <ActivityIndicator
          color={colors.text.primary}
          size="small"
          style={styles.loadingIndicator}
        />
      </View>
    </SafeAreaView>
  );
}

export function AudiobookLibraryErrorState({
  onBack,
  onRetry,
}: {
  onBack?: () => void;
  onRetry?: () => void;
}) {
  const { t } = useI18n();
  const { surfaces } = useMobileTheme();
  const styles = useThemedStyles(audiobookLibraryStyles);
  return (
    <SafeAreaView style={[surfaces.page, styles.page]}>
      <LibraryCategoryNav activeCategory="audiobooks" />
      <View style={styles.pagePadding}>
        {onBack ? <SourcesBackButton onPress={onBack} /> : null}
        <View style={styles.errorState}>
          <Text accessibilityRole="header" style={styles.errorTitle}>
            {t("content:audiobook.unavailable")}
          </Text>
          <Text style={styles.errorMessage}>
            {t("content:audiobook.loadFailed")}
          </Text>
          {onRetry ? (
            <TouchableOpacity
              accessibilityRole="button"
              style={styles.retryButton}
              onPress={onRetry}
            >
              <Text style={styles.retryButtonText}>
                {t("common:actions.retry")}
              </Text>
            </TouchableOpacity>
          ) : null}
        </View>
      </View>
    </SafeAreaView>
  );
}

export function AudiobookLibraryContent({
  books,
  menuBookId = null,
  onAddAudiobook,
  onBack,
  onOpenBook,
  onPlayBook,
  onRefresh,
  onRequestUnsubscribe,
  onToggleMenu,
  playingBookId = null,
  refreshing = false,
  resolvingBookId = null,
}: AudiobookLibraryContentProps) {
  const { t } = useI18n();
  const { surfaces, colors } = useMobileTheme();
  const styles = useThemedStyles(audiobookLibraryStyles);

  return (
    <SafeAreaView style={[surfaces.page, styles.page]}>
      <LibraryCategoryNav activeCategory="audiobooks" />
      <FlatList
        data={books}
        numColumns={2}
        keyExtractor={(item) => item.id}
        keyboardShouldPersistTaps="handled"
        refreshing={refreshing}
        onRefresh={onRefresh}
        showsVerticalScrollIndicator={false}
        columnWrapperStyle={books.length > 0 ? styles.gridRow : undefined}
        contentContainerStyle={styles.listContent}
        ListHeaderComponent={
          <View>
            {onBack ? <SourcesBackButton onPress={onBack} /> : null}
            <View style={styles.header}>
              <View style={styles.headerCopy}>
                <Text accessibilityRole="header" style={styles.heading}>
                  {t("content:audiobook.title")}
                </Text>
                <Text style={styles.headerDescription}>
                  {t("content:audiobook.emptyHint")}
                </Text>
              </View>
              <View style={styles.headerActions}>
                {onAddAudiobook ? (
                  <StyledPressable
                    accessibilityRole="button"
                    onPress={onAddAudiobook}
                    style={({ pressed }) => [
                      styles.addButton,
                      pressed ? styles.addButtonPressed : null,
                    ]}
                  >
                    <Plus color={colors.action.primaryFg} size={17} />
                    <Text style={styles.addButtonText}>
                      {t("content:audiobook.addAudiobook")}
                    </Text>
                  </StyledPressable>
                ) : null}
                {onRefresh ? (
                  <StyledPressable
                    accessibilityLabel={t("common:actions.refresh")}
                    accessibilityRole="button"
                    disabled={refreshing}
                    onPress={onRefresh}
                    style={({ pressed }) => [
                      styles.refreshButton,
                      refreshing ? styles.disabled : null,
                      pressed ? styles.refreshButtonPressed : null,
                    ]}
                  >
                    {refreshing ? (
                      <ActivityIndicator
                        color={colors.text.primary}
                        size="small"
                      />
                    ) : (
                      <RefreshCw color={colors.text.primary} size={18} />
                    )}
                  </StyledPressable>
                ) : null}
              </View>
            </View>
          </View>
        }
        renderItem={({ item, index }) => (
          <AudiobookLibraryCard
            item={item}
            imagePriority={index < 2 ? "high" : undefined}
            isMenuOpen={menuBookId === item.id}
            isPlaying={playingBookId === item.id}
            isResolving={resolvingBookId === item.id}
            onOpen={() => onOpenBook(item)}
            onPlay={() => onPlayBook(item)}
            onRequestUnsubscribe={
              onRequestUnsubscribe
                ? () => onRequestUnsubscribe(item)
                : undefined
            }
            onToggleMenu={
              onToggleMenu
                ? () => onToggleMenu(menuBookId === item.id ? null : item.id)
                : undefined
            }
          />
        )}
        ListEmptyComponent={
          <AudiobookLibraryEmptyState onAddAudiobook={onAddAudiobook} />
        }
      />
    </SafeAreaView>
  );
}

export const AudiobookLibraryCard = memo(function AudiobookLibraryCard({
  imagePriority,
  isMenuOpen,
  isPlaying,
  isResolving,
  item,
  onOpen,
  onPlay,
  onRequestUnsubscribe,
  onToggleMenu,
}: {
  imagePriority?: "high";
  isMenuOpen: boolean;
  isPlaying: boolean;
  isResolving: boolean;
  item: AudiobookLibraryItem;
  onOpen: () => void;
  onPlay: () => void;
  onRequestUnsubscribe?: () => void;
  onToggleMenu?: () => void;
}) {
  const { formatter, t } = useI18n();
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(audiobookLibraryStyles);
  const coverUrl = resolveSourceListCoverUrl(item);
  const [coverFailed, setCoverFailed] = useState(false);
  const trackCount = Math.max(0, item.track_count ?? 0);
  const canUnsubscribe =
    item.source_kind === "rss" &&
    item.subscribed !== false &&
    typeof item.feed_id === "number";
  const provenance =
    item.provenance_label ||
    (item.source_kind === "rss" ? t("content:audiobook.rss.label") : null);
  const metadata = [
    item.transcript_status === "completed" || item.has_subtitles
      ? t("content:audiobook.transcribed")
      : null,
    provenance,
  ]
    .filter(Boolean)
    .join(" · ");

  useEffect(() => setCoverFailed(false), [coverUrl]);

  return (
    <View style={styles.gridCell}>
      <View style={styles.coverShell}>
        <StyledPressable
          accessibilityLabel={t(
            isPlaying
              ? "content:audiobook.pauseAudiobook"
              : "content:audiobook.playA11y",
            {
              availability: t("content:audiobook.availability.remote"),
              title: item.title,
            },
          )}
          accessibilityRole="button"
          disabled={isResolving}
          onPress={onPlay}
          style={({ pressed }) => [
            styles.coverButton,
            isPlaying ? styles.activeCover : null,
            pressed ? styles.coverPressed : null,
          ]}
        >
          <View style={styles.generatedCover}>
            <Headphones color={colors.text.muted} size={34} />
            <Text numberOfLines={3} style={styles.generatedCoverTitle}>
              {item.title}
            </Text>
          </View>
          {coverUrl && !coverFailed ? (
            <CachedCoverImage
              accessibilityIgnoresInvertColors
              contentFit="cover"
              onError={() => setCoverFailed(true)}
              priority={imagePriority}
              recyclingKey={coverUrl}
              source={{ uri: coverUrl }}
              style={StyleSheet.absoluteFill}
              transition={0}
            />
          ) : null}

          {trackCount > 0 ? (
            <View style={styles.trackBadge}>
              <Text numberOfLines={1} style={styles.trackBadgeText}>
                {t("content:audiobook.trackCount", {
                  count: trackCount,
                  formattedCount: formatter.formatNumber(trackCount),
                })}
              </Text>
            </View>
          ) : null}

          <View style={styles.playBadge}>
            {isResolving ? (
              <ActivityIndicator color={colors.text.primary} size="small" />
            ) : isPlaying ? (
              <Pause color={colors.text.primary} size={17} />
            ) : (
              <Play color={colors.text.primary} size={17} />
            )}
          </View>
        </StyledPressable>

        {canUnsubscribe && onToggleMenu ? (
          <View style={styles.coverMenu}>
            <StyledPressable
              accessibilityLabel={t(
                isMenuOpen
                  ? "content:audiobook.closeOptionsA11y"
                  : "content:audiobook.openOptionsA11y",
                { title: item.title },
              )}
              accessibilityRole="button"
              accessibilityState={{ expanded: isMenuOpen }}
              onPress={onToggleMenu}
              style={({ pressed }) => [
                styles.coverMenuButton,
                pressed ? styles.coverMenuButtonPressed : null,
              ]}
            >
              <MoreHorizontal color={colors.text.primary} size={17} />
            </StyledPressable>
            {isMenuOpen && onRequestUnsubscribe ? (
              <StyledPressable
                accessibilityLabel={t("content:audiobook.unsubscribeA11y", {
                  title: item.title,
                })}
                accessibilityRole="button"
                onPress={onRequestUnsubscribe}
                style={({ pressed }) => [
                  styles.coverMenuButton,
                  pressed ? styles.coverMenuButtonPressed : null,
                ]}
              >
                <Trash2 color={colors.status.errorFg} size={16} />
              </StyledPressable>
            ) : null}
          </View>
        ) : null}
      </View>

      <StyledPressable
        accessibilityLabel={t("content:audiobook.openBookA11y", {
          title: item.title,
        })}
        accessibilityRole="button"
        onPress={onOpen}
        style={({ pressed }) => [
          styles.metadataButton,
          pressed ? styles.metadataPressed : null,
        ]}
      >
        <Text numberOfLines={2} style={styles.bookTitle}>
          {item.title}
        </Text>
        {item.author ? (
          <Text numberOfLines={1} style={styles.author}>
            {item.author}
          </Text>
        ) : null}
        {metadata ? (
          <Text numberOfLines={2} style={styles.metadata}>
            {metadata}
          </Text>
        ) : null}
      </StyledPressable>
    </View>
  );
});

export function AudiobookLibraryEmptyState({
  onAddAudiobook,
}: {
  onAddAudiobook?: () => void;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(audiobookLibraryStyles);
  return (
    <View style={styles.emptyState}>
      <BookOpen color={colors.text.muted} size={42} />
      <Text accessibilityRole="header" style={styles.emptyTitle}>
        {t("content:audiobook.empty")}
      </Text>
      <Text style={styles.emptyMessage}>
        {t("sources:uploads.selection.audiobookFormats")}
      </Text>
      {onAddAudiobook ? (
        <StyledPressable
          accessibilityRole="button"
          onPress={onAddAudiobook}
          style={({ pressed }) => [
            styles.emptyAddButton,
            pressed ? styles.addButtonPressed : null,
          ]}
        >
          <Plus color={colors.action.primaryFg} size={17} />
          <Text style={styles.addButtonText}>
            {t("content:audiobook.addAudiobook")}
          </Text>
        </StyledPressable>
      ) : null}
    </View>
  );
}

const audiobookLibraryStyles = createThemedStyles(({ colors, shadows }) => ({
  activeCover: {
    borderColor: colors.border.strong,
    borderWidth: 1,
  },
  addButton: {
    alignItems: "center",
    backgroundColor: colors.action.primaryBg,
    borderRadius: 999,
    flexDirection: "row",
    gap: 6,
    minHeight: 44,
    paddingHorizontal: 13,
    ...shadows.accent,
  },
  addButtonPressed: { backgroundColor: colors.action.primaryBgPressed },
  addButtonText: {
    color: colors.action.primaryFg,
    fontSize: 12,
    fontWeight: "700",
  },
  author: {
    color: colors.text.secondary,
    fontSize: 12,
    lineHeight: 17,
    marginTop: 3,
  },
  bookTitle: {
    color: colors.text.primary,
    fontSize: 14,
    fontWeight: "700",
    lineHeight: 19,
    minHeight: 38,
  },
  coverButton: {
    aspectRatio: 2 / 3,
    backgroundColor: colors.surface.subtle,
    borderColor: colors.border.default,
    borderRadius: 14,
    borderWidth: 1,
    overflow: "hidden",
    position: "relative",
    width: "100%",
    ...shadows.soft,
  },
  coverMenu: {
    alignItems: "center",
    gap: 6,
    position: "absolute",
    right: 8,
    top: 8,
    zIndex: 20,
  },
  coverMenuButton: {
    alignItems: "center",
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.92),
    borderColor: colors.border.default,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    height: 36,
    justifyContent: "center",
    width: 36,
  },
  coverMenuButtonPressed: { backgroundColor: colors.surface.cardHover },
  coverPressed: { opacity: 0.84 },
  coverShell: { position: "relative" },
  disabled: { opacity: 0.5 },
  emptyAddButton: {
    alignItems: "center",
    backgroundColor: colors.action.primaryBg,
    borderRadius: 999,
    flexDirection: "row",
    gap: 7,
    marginTop: 20,
    minHeight: 44,
    paddingHorizontal: 18,
  },
  emptyMessage: {
    color: colors.text.muted,
    fontSize: 13,
    lineHeight: 20,
    marginTop: 8,
    maxWidth: 290,
    textAlign: "center",
  },
  emptyState: {
    alignItems: "center",
    borderColor: colors.border.default,
    borderRadius: 18,
    borderStyle: "dashed",
    borderWidth: 1,
    marginTop: 22,
    paddingHorizontal: 24,
    paddingVertical: 42,
  },
  emptyTitle: {
    color: colors.text.primary,
    fontSize: 18,
    fontWeight: "700",
    marginTop: 14,
  },
  errorMessage: {
    color: colors.text.secondary,
    fontSize: 14,
    lineHeight: 21,
    marginTop: 7,
    textAlign: "center",
  },
  errorState: {
    alignItems: "center",
    borderColor: colors.border.default,
    borderRadius: 18,
    borderWidth: 1,
    marginTop: 18,
    padding: 24,
  },
  errorTitle: {
    color: colors.text.primary,
    fontSize: 19,
    fontWeight: "700",
    textAlign: "center",
  },
  generatedCover: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    backgroundColor: colors.surface.subtle,
    justifyContent: "center",
    padding: 18,
  },
  generatedCoverTitle: {
    color: colors.text.secondary,
    fontSize: 12,
    fontWeight: "700",
    lineHeight: 17,
    marginTop: 12,
    textAlign: "center",
  },
  gridCell: { flex: 1, maxWidth: "48%", minWidth: 0 },
  gridRow: { gap: 13, marginBottom: 18 },
  header: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
    marginBottom: 24,
  },
  headerActions: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
  },
  headerCopy: { flex: 1, minWidth: 0 },
  headerDescription: {
    color: colors.text.muted,
    fontSize: 13,
    lineHeight: 19,
    marginTop: 6,
  },
  heading: {
    color: colors.text.primary,
    fontFamily: "Merriweather-Bold",
    fontSize: 29,
    fontWeight: "700",
    lineHeight: 36,
  },
  listContent: {
    flexGrow: 1,
    paddingBottom: 142,
    paddingHorizontal: 18,
    paddingTop: 16,
  },
  loadingAction: { height: 42, width: 100 },
  loadingCell: {
    flexBasis: "47%",
    flexGrow: 1,
    gap: 9,
    maxWidth: "48%",
  },
  loadingCover: {
    aspectRatio: 2 / 3,
    backgroundColor: colors.surface.raised,
    borderRadius: 14,
  },
  loadingGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 14,
    paddingHorizontal: 18,
    position: "relative",
  },
  loadingHeader: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    padding: 18,
  },
  loadingIndicator: {
    left: "50%",
    position: "absolute",
    top: 80,
  },
  loadingLine: {
    backgroundColor: colors.surface.raised,
    borderRadius: 8,
    height: 14,
  },
  loadingMetadata: { height: 11, width: "64%" },
  loadingTitle: { height: 32, width: 152 },
  metadata: {
    color: colors.text.muted,
    fontSize: 11,
    lineHeight: 16,
    marginTop: 5,
  },
  metadataButton: {
    borderRadius: 9,
    marginTop: 10,
    minHeight: 72,
    padding: 2,
  },
  metadataPressed: { backgroundColor: colors.surface.subtle },
  page: { backgroundColor: colors.surface.canvas, flex: 1 },
  pagePadding: { flex: 1, paddingHorizontal: 18, paddingTop: 16 },
  playBadge: {
    alignItems: "center",
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.92),
    borderColor: colors.border.default,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    bottom: 9,
    height: 38,
    justifyContent: "center",
    position: "absolute",
    right: 9,
    width: 38,
  },
  refreshButton: {
    alignItems: "center",
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
    borderRadius: 999,
    borderWidth: 1,
    height: 44,
    justifyContent: "center",
    width: 44,
    ...shadows.soft,
  },
  refreshButtonPressed: { backgroundColor: colors.surface.cardHover },
  retryButton: {
    backgroundColor: colors.action.primaryBg,
    borderRadius: 999,
    marginTop: 18,
    minHeight: 44,
    paddingHorizontal: 20,
    justifyContent: "center",
  },
  retryButtonText: {
    color: colors.action.primaryFg,
    fontSize: 14,
    fontWeight: "700",
  },
  trackBadge: {
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.92),
    borderColor: colors.border.default,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    bottom: 10,
    left: 9,
    maxWidth: "62%",
    paddingHorizontal: 8,
    paddingVertical: 5,
    position: "absolute",
  },
  trackBadgeText: {
    color: colors.text.secondary,
    fontSize: 10,
    fontWeight: "700",
  },
}));

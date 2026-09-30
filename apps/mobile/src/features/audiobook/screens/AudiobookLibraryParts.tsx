import { memo, type ReactNode, useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  FlatList,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import {
  BookOpen,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  Trash2,
} from "lucide-react-native";
import type { AudiobookLibraryItem } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";

import { CachedCoverImage } from "../../../components/CachedCoverImage";
import { GeneratedCover } from "../../../components/GeneratedCover";
import { LibraryCategoryNav } from "../../../components/library/LibraryCategoryNav";
import {
  MobileLibraryCoverSkeleton,
  MobileLibraryGridSkeleton,
} from "../../../components/library/MobileLibraryGridSkeleton";
import { MobileLibraryToolbar } from "../../../components/library/MobileLibraryToolbar";
import { StyledPressable } from "../../../components/ui/StyledPressable";
import { resolveSourceListCoverUrl } from "../../sources/sourceCoverUrl";
import { motionTokens, rgbaToken } from "../../../styles/tokens";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";

type AudiobookLibraryContentProps = {
  books: AudiobookLibraryItem[];
  embeddedInLibraryPager?: boolean;
  collectionFilter?: ReactNode;
  menuBookId?: string | null;
  onAddAudiobook?: () => void;
  onClearFilters?: () => void;
  onOpenBook: (book: AudiobookLibraryItem) => void;
  onPlayBook: (book: AudiobookLibraryItem) => void;
  onRefresh?: () => void;
  onRequestUnsubscribe?: (book: AudiobookLibraryItem) => void;
  onRequestRemove?: (book: AudiobookLibraryItem) => void;
  onSearchQueryChange?: (query: string) => void;
  onToggleMenu?: (bookId: string | null) => void;
  playingBookId?: string | null;
  refreshing?: boolean;
  resolvingBookId?: string | null;
  searchQuery?: string;
  unfilteredBookCount?: number;
};

function AudiobookLibraryShell({
  children,
  embeddedInLibraryPager = false,
}: {
  children: ReactNode;
  embeddedInLibraryPager?: boolean;
}) {
  const { surfaces } = useMobileTheme();
  const styles = useThemedStyles(audiobookLibraryStyles);

  if (embeddedInLibraryPager) {
    return <View style={[surfaces.page, styles.page]}>{children}</View>;
  }

  return (
    <SafeAreaView style={[surfaces.page, styles.page]}>
      <LibraryCategoryNav activeCategory="audiobooks" />
      {children}
    </SafeAreaView>
  );
}

export function AudiobookLibraryLoadingState({
  embeddedInLibraryPager = false,
}: {
  embeddedInLibraryPager?: boolean;
}) {
  const styles = useThemedStyles(audiobookLibraryStyles);
  const { t } = useI18n();
  return (
    <AudiobookLibraryShell embeddedInLibraryPager={embeddedInLibraryPager}>
      <MobileLibraryGridSkeleton
        label={t("common:status.loading")}
        style={styles.loadingGrid}
      />
    </AudiobookLibraryShell>
  );
}

export function AudiobookLibraryErrorState({
  embeddedInLibraryPager = false,
  onRetry,
}: {
  embeddedInLibraryPager?: boolean;
  onRetry?: () => void;
}) {
  const { t } = useI18n();
  const styles = useThemedStyles(audiobookLibraryStyles);
  return (
    <AudiobookLibraryShell embeddedInLibraryPager={embeddedInLibraryPager}>
      <View style={styles.pagePadding}>
        <View style={styles.errorState}>
          <Text accessibilityRole="header" style={styles.errorTitle}>
            {t("content:audiobook.unavailable")}
          </Text>
          <Text style={styles.errorMessage}>
            {t("content:audiobook.loadFailed")}
          </Text>
          {onRetry ? (
            <StyledPressable
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.retryButton,
                pressed ? styles.addButtonPressed : null,
              ]}
              onPress={onRetry}
            >
              <Text style={styles.retryButtonText}>
                {t("common:actions.retry")}
              </Text>
            </StyledPressable>
          ) : null}
        </View>
      </View>
    </AudiobookLibraryShell>
  );
}

export function AudiobookLibraryContent({
  books,
  embeddedInLibraryPager = false,
  collectionFilter,
  menuBookId = null,
  onAddAudiobook,
  onClearFilters,
  onOpenBook,
  onPlayBook,
  onRefresh,
  onRequestUnsubscribe,
  onRequestRemove,
  onSearchQueryChange,
  onToggleMenu,
  playingBookId = null,
  refreshing = false,
  resolvingBookId = null,
  searchQuery = "",
  unfilteredBookCount = books.length,
}: AudiobookLibraryContentProps) {
  const { t } = useI18n();
  const styles = useThemedStyles(audiobookLibraryStyles);

  return (
    <AudiobookLibraryShell embeddedInLibraryPager={embeddedInLibraryPager}>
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
            <MobileLibraryToolbar
              addAction={
                onAddAudiobook
                  ? {
                      accessibilityLabel: t("content:audiobook.addAudiobook"),
                      onPress: onAddAudiobook,
                    }
                  : undefined
              }
              isRefreshPending={refreshing}
              onRefresh={onRefresh}
              search={
                onSearchQueryChange
                  ? {
                      noun: t("sources:library.searchNouns.audiobook"),
                      onChange: onSearchQueryChange,
                      query: searchQuery,
                    }
                  : undefined
              }
            />
            {collectionFilter}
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
            onRequestRemove={
              onRequestRemove ? () => onRequestRemove(item) : undefined
            }
            onToggleMenu={
              onToggleMenu
                ? () => onToggleMenu(menuBookId === item.id ? null : item.id)
                : undefined
            }
          />
        )}
        ListEmptyComponent={
          unfilteredBookCount > 0 ? (
            <AudiobookLibraryFilteredEmptyState onShowAll={onClearFilters} />
          ) : (
            <AudiobookLibraryEmptyState onAddAudiobook={onAddAudiobook} />
          )
        }
      />
    </AudiobookLibraryShell>
  );
}

/** Keyed by item/artwork identity by the card; a recycled row must not inherit
 * display readiness or late callbacks from its previous native image. */
function AudiobookLibraryCover({
  coverUrl,
  imagePriority,
  title,
}: {
  coverUrl?: string;
  imagePriority?: "high";
  title: string;
}) {
  const [displayState, setDisplayState] = useState<
    "loading" | "displayed" | "unavailable"
  >(coverUrl ? "loading" : "unavailable");
  const loading = displayState === "loading";
  const placeholderOpacity = useSharedValue(1);
  const placeholderStyle = useAnimatedStyle(() => ({
    opacity: placeholderOpacity.value,
  }));
  const handleDisplay = useCallback(() => setDisplayState("displayed"), []);
  const handleUnavailable = useCallback(
    () => setDisplayState("unavailable"),
    [],
  );
  const handleSettled = useCallback(
    () =>
      setDisplayState((current) =>
        current === "loading" ? "unavailable" : current,
      ),
    [],
  );

  useEffect(() => {
    if (loading) return;
    placeholderOpacity.value = withTiming(0, {
      duration: motionTokens.duration.standard,
      easing: Easing.out(Easing.cubic),
      reduceMotion: ReduceMotion.System,
    });
    const subscription = AppState.addEventListener("change", () => {
      // Keep a settled cover revealed after Fabric restores retained views.
      cancelAnimation(placeholderOpacity);
      placeholderOpacity.value = 0;
    });
    return () => {
      subscription.remove();
      cancelAnimation(placeholderOpacity);
    };
  }, [loading, placeholderOpacity]);

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {displayState === "unavailable" ? (
        <GeneratedCover glyph={title.charAt(0)} kind="audio" title={title} />
      ) : null}
      {coverUrl ? (
        <CachedCoverImage
          accessibilityIgnoresInvertColors
          contentFit="cover"
          onDisplay={handleDisplay}
          onError={handleUnavailable}
          onSettled={handleSettled}
          priority={imagePriority}
          recyclingKey={coverUrl}
          source={{ uri: coverUrl }}
          style={StyleSheet.absoluteFill}
          transition={0}
        />
      ) : null}
      <Animated.View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, placeholderStyle]}
        testID="audiobook-cover-placeholder"
      >
        <MobileLibraryCoverSkeleton />
      </Animated.View>
    </View>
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
  onRequestRemove,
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
  onRequestRemove?: () => void;
  onToggleMenu?: () => void;
}) {
  const { formatter, t } = useI18n();
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(audiobookLibraryStyles);
  const coverUrl = resolveSourceListCoverUrl(item);
  const trackCount = Math.max(0, item.track_count ?? 0);
  const author = item.author?.trim();
  const canUnsubscribe =
    item.source_kind === "rss" &&
    item.subscribed !== false &&
    typeof item.feed_id === "number";
  const canRemove =
    (item.source_kind === "operator" || item.source_kind === "managed") &&
    typeof item.id === "string" &&
    Boolean(item.id.trim()) &&
    Boolean(onRequestRemove);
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
          <AudiobookLibraryCover
            key={JSON.stringify([item.id, coverUrl])}
            coverUrl={coverUrl}
            imagePriority={imagePriority}
            title={item.title}
          />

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

        {(canUnsubscribe || canRemove) && onToggleMenu ? (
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
              onPress={(event) => {
                event?.stopPropagation();
                onToggleMenu();
              }}
              style={({ pressed }) => [
                styles.coverMenuButton,
                pressed ? styles.coverMenuButtonPressed : null,
              ]}
            >
              <MoreHorizontal color={colors.text.primary} size={17} />
            </StyledPressable>
            {isMenuOpen && canUnsubscribe && onRequestUnsubscribe ? (
              <StyledPressable
                accessibilityLabel={t("content:audiobook.unsubscribeA11y", {
                  title: item.title,
                })}
                accessibilityRole="button"
                onPress={(event) => {
                  event?.stopPropagation();
                  onRequestUnsubscribe();
                }}
                style={({ pressed }) => [
                  styles.coverMenuButton,
                  pressed ? styles.coverMenuButtonPressed : null,
                ]}
              >
                <Trash2 color={colors.status.errorFg} size={16} />
              </StyledPressable>
            ) : null}
            {isMenuOpen && canRemove && onRequestRemove ? (
              <StyledPressable
                accessibilityLabel={t("content:libraryRemoval.a11y", {
                  title: item.title,
                })}
                accessibilityRole="button"
                onPress={(event) => {
                  event?.stopPropagation();
                  onRequestRemove();
                }}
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
        disabled={isResolving}
        style={({ pressed }) => [
          styles.metadataButton,
          pressed ? styles.metadataPressed : null,
        ]}
      >
        <Text numberOfLines={2} style={styles.bookTitle}>
          {item.title}
        </Text>
        {author ? (
          <Text numberOfLines={1} style={styles.author}>
            {author}
          </Text>
        ) : null}
        {metadata ? (
          <Text numberOfLines={1} style={styles.metadata}>
            {metadata}
          </Text>
        ) : null}
      </StyledPressable>
    </View>
  );
});

export function AudiobookLibraryFilteredEmptyState({
  onShowAll,
}: {
  onShowAll?: () => void;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(audiobookLibraryStyles);
  const noun = t("sources:library.searchNouns.audiobook");
  return (
    <View style={styles.emptyState}>
      <BookOpen color={colors.text.muted} size={42} />
      <Text accessibilityRole="header" style={styles.emptyTitle}>
        {t("sources:library.search.noneTitle", { noun })}
      </Text>
      <Text style={styles.emptyMessage}>
        {t("sources:library.search.noneMessage")}
      </Text>
      {onShowAll ? (
        <StyledPressable
          accessibilityRole="button"
          onPress={onShowAll}
          style={({ pressed }) => [
            styles.showAllButton,
            pressed ? styles.refreshButtonPressed : null,
          ]}
        >
          <Text style={styles.showAllButtonText}>
            {t("sources:library.actions.showAll")}
          </Text>
        </StyledPressable>
      ) : null}
    </View>
  );
}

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
    end: 8,
    top: 8,
    zIndex: 20,
  },
  coverMenuButton: {
    alignItems: "center",
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.92),
    borderColor: colors.border.default,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    height: 44,
    justifyContent: "center",
    width: 44,
  },
  coverMenuButtonPressed: { backgroundColor: colors.surface.cardHover },
  coverPressed: { opacity: 0.84 },
  coverShell: { position: "relative" },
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
  gridCell: { flex: 1, maxWidth: "48%", minWidth: 0 },
  gridRow: { gap: 13, marginBottom: 18 },
  listContent: {
    flexGrow: 1,
    paddingBottom: 142,
    paddingHorizontal: 16,
    paddingTop: 16,
  },
  loadingGrid: {
    paddingHorizontal: 16,
    paddingTop: 16,
  },
  metadata: {
    color: colors.text.muted,
    fontSize: 11,
    lineHeight: 16,
    marginTop: 5,
  },
  metadataButton: {
    borderRadius: 9,
    minHeight: 44,
    marginTop: 10,
    overflow: "hidden",
    padding: 2,
  },
  metadataPressed: { backgroundColor: colors.surface.subtle },
  page: { backgroundColor: colors.surface.canvas, flex: 1 },
  pagePadding: { flex: 1, paddingHorizontal: 16, paddingTop: 16 },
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
  showAllButton: {
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
    borderRadius: 999,
    borderWidth: 1,
    justifyContent: "center",
    marginTop: 18,
    minHeight: 44,
    paddingHorizontal: 18,
  },
  showAllButtonText: {
    color: colors.text.primary,
    fontSize: 13,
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

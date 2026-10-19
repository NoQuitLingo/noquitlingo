import { useCallback, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { AlertTriangle, Images, ScanText } from "lucide-react-native";
import { type MessageKey } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  deriveVisualReadingCardState,
  getVisualReadingProblemReason,
  getVisualReadingProgressInfo,
  type VisualReadingProblemReason,
} from "@lumoralingo/shared";

import { CachedCoverImage } from "../../components/CachedCoverImage";
import { MobileLibraryCoverPlaceholder } from "../../components/library/MobileLibraryCoverPlaceholder";
import { StyledPressable } from "../../components/ui/StyledPressable";
import { playMobileHaptic } from "../../lib/mobileHaptics";
import { rgbaToken } from "../../styles/tokens";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { isProtectedAssetUrl, resolveAssetUrl } from "../../utils/navHelpers";
import type {
  ComicCatalogItemWithProgress,
  ContentOcrJobResponse,
} from "./comicApi";
import {
  getOcrJobLabelState,
  isActiveOcrJob,
  type ComicOcrJobLabelState,
} from "./comicOcrJobState";

const getComicItemId = (item: ComicCatalogItemWithProgress) =>
  String(item.id || item.filename || "").trim();

const getComicFormatLabel = (item: ComicCatalogItemWithProgress) =>
  String(item.format || "zip")
    .trim()
    .toUpperCase();

const PROBLEM_MESSAGE_KEYS: Record<VisualReadingProblemReason, MessageKey> = {
  missing_file: "content:comic.problems.missingFile",
  no_readable_pages: "content:comic.problems.noReadablePages",
  unsupported_format: "content:comic.problems.unsupportedFormat",
  unreadable_archive: "content:comic.problems.unreadableArchive",
  generic_unreadable: "content:comic.problems.genericUnreadable",
  empty_archive: "content:comic.problems.emptyArchive",
};

const OCR_JOB_MESSAGE_KEYS: Record<ComicOcrJobLabelState["kind"], MessageKey> =
  {
    whole_comic: "content:comic.ocrWholeComic",
    queued: "content:comic.ocrQueued",
    processing: "content:comic.ocrProgress",
    failed: "content:comic.ocrFailed",
    ready: "content:comic.ocrJobReady",
    cancelled: "content:comic.ocrCancelled",
  };

/** Reset native display readiness before a recycled card changes artwork. */
function ComicLibraryCover({
  imageSource,
  title,
}: {
  imageSource?: { uri: string; headers?: Record<string, string> };
  title: string;
}) {
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(comicCardStyles);
  const [ready, setReady] = useState(!imageSource);
  const handleSettled = useCallback(() => setReady(true), []);

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <View style={styles.coverFallback}>
        <Images color={colors.text.muted} size={34} />
        <Text numberOfLines={3} style={styles.coverFallbackTitle}>
          {title}
        </Text>
      </View>
      {imageSource ? (
        <CachedCoverImage
          contentFit="cover"
          onDisplay={handleSettled}
          onSettled={handleSettled}
          recyclingKey={imageSource.uri}
          source={imageSource}
          style={StyleSheet.absoluteFill}
          testID="comic-cover-image"
          transition={0}
        />
      ) : null}
      <MobileLibraryCoverPlaceholder
        ready={ready}
        testID="comic-cover-placeholder"
      />
    </View>
  );
}

export function ComicLibraryCard({
  item,
  imageAuthToken,
  ocrJob,
  isStartingOcrJob,
  onOpen,
  onStartOcrJob,
  onRemove,
}: {
  item: ComicCatalogItemWithProgress & { progressKnown?: boolean };
  imageAuthToken: string | null;
  ocrJob?: ContentOcrJobResponse | null;
  isStartingOcrJob?: boolean;
  onOpen: (item: ComicCatalogItemWithProgress) => void;
  onStartOcrJob: (item: ComicCatalogItemWithProgress) => void;
  onRemove?: (item: ComicCatalogItemWithProgress) => void;
}) {
  const { formatter, t } = useI18n();
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(comicCardStyles);
  const title = String(
    item.title || item.filename || t("content:comic.untitled"),
  ).trim();
  const itemId = getComicItemId(item);
  const pageCount = Math.max(0, Number(item.page_count || 0));
  const state = deriveVisualReadingCardState(item);
  const problemReason = getVisualReadingProblemReason(item);
  const problemText = problemReason
    ? t(PROBLEM_MESSAGE_KEYS[problemReason])
    : null;
  const progress = getVisualReadingProgressInfo(item);
  const progressLabel = progress
    ? t("content:comic.pagePosition", {
        page: formatter.formatNumber(progress.index + 1),
        total: formatter.formatNumber(progress.pageCount),
      })
    : null;
  const lastRead = item.progress?.updated_at
    ? formatter.formatInstant(item.progress.updated_at, {
        month: "short",
        day: "numeric",
      })
    : null;
  const coverUrl = resolveAssetUrl(item.thumbnail_url);
  // Durable identity stays credential-free; the scoped cover owner handles its
  // retained file first and these headers only support a live network fallback.
  const imageSource = coverUrl
    ? {
        uri: coverUrl,
        ...(imageAuthToken && isProtectedAssetUrl(coverUrl)
          ? { headers: { Authorization: `Bearer ${imageAuthToken}` } }
          : {}),
      }
    : undefined;
  const canOpen = Boolean(itemId) && state !== "unreadable";
  const isOcrBusy = Boolean(isStartingOcrJob) || isActiveOcrJob(ocrJob);
  const ocrLabelState = getOcrJobLabelState(ocrJob);
  const ocrLabel = ocrLabelState
    ? t(OCR_JOB_MESSAGE_KEYS[ocrLabelState.kind], {
        progress:
          ocrLabelState.kind === "processing"
            ? formatter.formatNumber(ocrLabelState.progressPercent / 100, {
                style: "percent",
              })
            : undefined,
      })
    : null;
  const visibleOcrStatus = ocrJob || isStartingOcrJob ? ocrLabel : null;
  const formatLabel = getComicFormatLabel(item);

  return (
    <View style={styles.card}>
      <StyledPressable
        accessibilityLabel={problemText ? `${title}. ${problemText}` : title}
        accessibilityRole="button"
        accessibilityState={{ disabled: !canOpen }}
        disabled={!canOpen}
        onPress={() => {
          playMobileHaptic("selection");
          onOpen(item);
        }}
        style={({ pressed }) => [
          styles.cover,
          !canOpen ? styles.coverDisabled : null,
          pressed ? styles.coverPressed : null,
        ]}
      >
        <ComicLibraryCover
          key={JSON.stringify([itemId, coverUrl])}
          imageSource={imageSource}
          title={title}
        />

        <View
          style={[styles.topBadge, problemText ? styles.problemBadge : null]}
        >
          {problemText ? (
            <AlertTriangle color={colors.status.warning} size={11} />
          ) : null}
          <Text
            numberOfLines={1}
            style={[
              styles.topBadgeText,
              problemText ? styles.problemBadgeText : null,
            ]}
          >
            {problemText || visibleOcrStatus || formatLabel}
          </Text>
        </View>

        {canOpen ? (
          <StyledPressable
            accessibilityLabel={t("content:comic.startOcr", { title })}
            accessibilityRole="button"
            accessibilityState={{ busy: isOcrBusy, disabled: isOcrBusy }}
            disabled={isOcrBusy}
            onPress={(event) => {
              event.stopPropagation();
              onStartOcrJob(item);
            }}
            style={({ pressed }) => [
              styles.ocrButton,
              pressed ? styles.overlayPressed : null,
            ]}
          >
            {isOcrBusy ? (
              <ActivityIndicator color={colors.text.primary} size="small" />
            ) : (
              <ScanText color={colors.text.primary} size={16} />
            )}
          </StyledPressable>
        ) : null}

        {pageCount > 0 ? (
          <View style={styles.pageBadge}>
            <Text numberOfLines={1} style={styles.pageBadgeText}>
              {t("content:comic.pageCount", {
                count: pageCount,
                formattedCount: formatter.formatNumber(pageCount),
              })}
            </Text>
          </View>
        ) : null}
      </StyledPressable>

      <View style={styles.metadata}>
        <Text numberOfLines={2} style={styles.title}>
          {title}
        </Text>
        <Text numberOfLines={1} style={styles.detail}>
          {progressLabel ||
            t("content:comic.formatDescription", { format: formatLabel })}
        </Text>
        <Text numberOfLines={1} style={styles.lastRead}>
          {lastRead ? t("content:comic.lastReadAt", { date: lastRead }) : " "}
        </Text>
      </View>
      {typeof item.id === "string" && item.id.trim() && onRemove ? (
        <StyledPressable
          accessibilityRole="button"
          accessibilityLabel={t("content:libraryRemoval.a11y", { title })}
          onPress={(event) => {
            event.stopPropagation();
            onRemove(item);
          }}
          style={({ pressed }) => [
            styles.removeButton,
            pressed ? styles.overlayPressed : null,
          ]}
        >
          <Text style={styles.removeText}>
            {t("content:libraryRemoval.action")}
          </Text>
        </StyledPressable>
      ) : null}
    </View>
  );
}

const comicCardStyles = createThemedStyles(({ colors, shadows }) => ({
  card: {
    flex: 1,
    maxWidth: "48%",
    minWidth: 0,
  },
  cover: {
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
  coverDisabled: {
    opacity: 0.88,
  },
  coverFallback: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    backgroundColor: rgbaToken(colors.action.secondaryBgRgb, 0.16),
    justifyContent: "center",
    padding: 18,
  },
  coverFallbackTitle: {
    color: colors.text.secondary,
    fontSize: 12,
    fontWeight: "700",
    lineHeight: 17,
    marginTop: 12,
    textAlign: "center",
  },
  coverPressed: {
    opacity: 0.84,
  },
  detail: {
    color: colors.text.muted,
    fontSize: 11,
    height: 16,
    lineHeight: 16,
    marginTop: 4,
  },
  lastRead: {
    color: colors.text.muted,
    fontSize: 10,
    height: 14,
    lineHeight: 14,
    marginTop: 3,
  },
  metadata: {
    height: 82,
    marginTop: 10,
    overflow: "hidden",
    paddingHorizontal: 2,
  },
  ocrButton: {
    alignItems: "center",
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.94),
    borderColor: colors.border.default,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    height: 36,
    justifyContent: "center",
    position: "absolute",
    right: 8,
    top: 8,
    width: 36,
    zIndex: 20,
  },
  overlayPressed: {
    backgroundColor: colors.surface.cardHover,
  },
  removeButton: {
    minHeight: 44,
    borderRadius: 10,
    justifyContent: "center",
    paddingHorizontal: 4,
    paddingVertical: 8,
  },
  removeText: { color: colors.status.errorFg, fontSize: 12, fontWeight: "600" },
  pageBadge: {
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.94),
    borderColor: colors.border.default,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    bottom: 9,
    left: 8,
    maxWidth: "62%",
    paddingHorizontal: 8,
    paddingVertical: 5,
    position: "absolute",
  },
  pageBadgeText: {
    color: colors.text.secondary,
    fontSize: 9,
    fontWeight: "700",
  },
  problemBadge: {
    borderColor: rgbaToken(colors.status.warningRgb, 0.55),
  },
  problemBadgeText: {
    color: colors.status.warning,
  },
  title: {
    color: colors.text.primary,
    fontSize: 14,
    fontWeight: "700",
    height: 38,
    lineHeight: 19,
  },
  topBadge: {
    alignItems: "center",
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.94),
    borderColor: colors.border.default,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    gap: 4,
    left: 8,
    maxWidth: "62%",
    paddingHorizontal: 8,
    paddingVertical: 5,
    position: "absolute",
    top: 8,
    zIndex: 20,
  },
  topBadgeText: {
    color: colors.text.secondary,
    fontSize: 9,
    fontWeight: "700",
  },
}));

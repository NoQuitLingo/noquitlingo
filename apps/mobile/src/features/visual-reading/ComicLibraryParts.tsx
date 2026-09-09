import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { CachedCoverImage } from "../../components/CachedCoverImage";
import { ScanText } from "lucide-react-native";
import { type MessageKey } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  deriveVisualReadingCardState,
  getVisualReadingProblemReason,
  getVisualReadingProgressInfo,
  type VisualReadingCardState,
  type VisualReadingProblemReason,
} from "@lumoralingo/shared";

import { rgbaToken } from "../../styles/tokens";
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
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";

const styles = createThemedStyles(({ colors }) => ({
  coverFallback: {
    backgroundColor: rgbaToken(colors.action.secondaryBgRgb, 0.16),
  },
  problemBadge: {
    backgroundColor: rgbaToken(colors.status.warningRgb, 0.1),
    borderColor: rgbaToken(colors.status.warningRgb, 0.35),
  },
  progressTrack: {
    backgroundColor: colors.surface.raised,
  },
  progressFill: {
    backgroundColor: colors.action.primaryBg,
  },
}));

const getComicItemId = (item: ComicCatalogItemWithProgress) =>
  String(item.id || item.filename || "").trim();

const getComicFormatLabel = (item: ComicCatalogItemWithProgress) =>
  String(item.format || "zip")
    .trim()
    .toUpperCase();

const STATE_MESSAGE_KEYS: Record<VisualReadingCardState, MessageKey> = {
  continue: "content:comic.states.continue",
  new: "content:comic.states.new",
  completed: "content:comic.states.completed",
  unreadable: "content:comic.states.unreadable",
};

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

export function ComicLibraryCard({
  item,
  imageAuthToken,
  ocrJob,
  isStartingOcrJob,
  onOpen,
  onStartOcrJob,
}: {
  item: ComicCatalogItemWithProgress & { progressKnown?: boolean };
  imageAuthToken: string | null;
  ocrJob?: ContentOcrJobResponse | null;
  isStartingOcrJob?: boolean;
  onOpen: (item: ComicCatalogItemWithProgress) => void;
  onStartOcrJob: (item: ComicCatalogItemWithProgress) => void;
}) {
  const { formatter, t } = useI18n();
  const { colors, surfaces, nativeWindFallbacks } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const title = String(
    item.title || item.filename || t("content:comic.untitled"),
  ).trim();
  const itemId = getComicItemId(item);
  const pageCount = Number(item.page_count || 0);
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
  const coverUrl = resolveAssetUrl(item.thumbnail_url);
  // Durable identity must stay credential-free. The scoped cover transport
  // resolves current auth itself; headers are only a direct-network fallback.
  // A token refresh must not prevent an already cached cover from displaying.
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
  const ocrProgressPercent = Math.max(
    0,
    Math.min(100, Math.round(ocrJob?.progress_percent || 0)),
  );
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

  return (
    <TouchableOpacity
      activeOpacity={canOpen ? 0.82 : 1}
      className="mb-3 rounded-3xl border bg-surface-card p-3"
      style={[surfaces.card, nativeWindFallbacks.borderDefault]}
      onPress={() => {
        if (canOpen) onOpen(item);
      }}
    >
      <View className="flex-row gap-3">
        <View
          className="h-32 w-24 overflow-hidden rounded-2xl"
          style={themedStyles.coverFallback}
        >
          {imageSource ? (
            <CachedCoverImage
              source={imageSource}
              style={StyleSheet.absoluteFill}
              contentFit="cover"
            />
          ) : null}
        </View>

        <View className="min-w-0 flex-1 py-1">
          <View className="flex-row items-start justify-between gap-2">
            <View className="min-w-0 flex-1">
              <Text
                className="text-text-primary text-base font-bold"
                numberOfLines={2}
              >
                {title}
              </Text>
              <Text className="text-text-muted mt-1 text-xs" numberOfLines={1}>
                {problemText
                  ? t("content:comic.unreadableArchive")
                  : state === "completed"
                    ? t("content:comic.states.completed")
                    : t("content:comic.pageCount", {
                        count: pageCount,
                        formattedCount: formatter.formatNumber(pageCount),
                      })}
              </Text>
            </View>
            {item.progressKnown !== false || state === "unreadable" ? (
              <View
                className="rounded-full border px-2 py-1"
                style={
                  problemText
                    ? themedStyles.problemBadge
                    : nativeWindFallbacks.borderDefault
                }
              >
                <Text className="text-text-secondary text-[10px] font-bold uppercase">
                  {t(STATE_MESSAGE_KEYS[state])}
                </Text>
              </View>
            ) : null}
          </View>

          <Text
            className="text-text-muted mt-3 text-xs leading-5"
            numberOfLines={2}
          >
            {problemText ||
              progressLabel ||
              t("content:comic.formatDescription", {
                format: getComicFormatLabel(item),
              })}
          </Text>

          {progress && state === "continue" ? (
            <View className="mt-3">
              <View className="flex-row items-center justify-between">
                <Text className="text-text-secondary text-[11px] font-bold uppercase">
                  {progressLabel}
                </Text>
                <Text className="text-text-muted text-[11px] font-semibold">
                  {formatter.formatNumber(progress.percent / 100, {
                    style: "percent",
                  })}
                </Text>
              </View>
              <View
                className="mt-1 h-1.5 overflow-hidden rounded-full"
                style={themedStyles.progressTrack}
              >
                <View
                  className="h-full rounded-full"
                  style={[
                    themedStyles.progressFill,
                    { width: `${Math.max(progress.percent, 4)}%` },
                  ]}
                />
              </View>
            </View>
          ) : null}

          {canOpen ? (
            <View className="mt-auto pt-3">
              <Text className="text-text-primary text-xs font-bold uppercase">
                {t(
                  item.progressKnown === false
                    ? "common:actions.continue"
                    : state === "completed"
                      ? "content:comic.actions.reread"
                      : state === "continue"
                        ? "content:comic.actions.resume"
                        : "content:comic.actions.startReader",
                )}
              </Text>
              <TouchableOpacity
                accessibilityLabel={t("content:comic.startOcr", { title })}
                className="mt-2 flex-row items-center self-start rounded-full border border-border-default bg-surface-raised px-3 py-2"
                style={nativeWindFallbacks.borderDefault}
                disabled={isOcrBusy}
                onPress={(event) => {
                  event.stopPropagation();
                  onStartOcrJob(item);
                }}
              >
                {isOcrBusy ? (
                  <ActivityIndicator
                    size="small"
                    color={colors.text.secondary}
                  />
                ) : (
                  <ScanText size={13} color={colors.text.secondary} />
                )}
                <Text className="text-text-secondary ml-1.5 text-[10px] font-bold uppercase">
                  {ocrLabel}
                </Text>
              </TouchableOpacity>
              {ocrJob ? (
                <View className="mt-2">
                  <View
                    className="h-1.5 overflow-hidden rounded-full"
                    style={themedStyles.progressTrack}
                  >
                    <View
                      className="h-full rounded-full"
                      style={[
                        themedStyles.progressFill,
                        {
                          width: `${Math.max(ocrProgressPercent, isOcrBusy ? 4 : 0)}%`,
                        },
                      ]}
                    />
                  </View>
                  <Text className="text-text-muted mt-1 text-[10px]">
                    {t("content:comic.ocrJobSummary", {
                      ready: formatter.formatNumber(ocrJob.ready_targets),
                      noText: formatter.formatNumber(ocrJob.no_text_targets),
                      failed: formatter.formatNumber(ocrJob.failed_targets),
                    })}
                  </Text>
                </View>
              ) : null}
            </View>
          ) : null}
        </View>
      </View>
    </TouchableOpacity>
  );
}

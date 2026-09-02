import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Image } from "expo-image";
import { ScanText } from "lucide-react-native";
import {
  deriveVisualReadingCardState,
  getVisualReadingProblemText,
  getVisualReadingProgressInfo,
  type VisualReadingCardState,
} from "@lumoralingo/shared";

import { rgbaToken } from "../../styles/tokens";
import { resolveAssetUrl } from "../../utils/navHelpers";
import { buildComicImageSource } from "./comicAssetUrl";
import type {
  ComicCatalogItemWithProgress,
  ContentOcrJobResponse,
} from "./comicApi";
import { getOcrJobLabel, isActiveOcrJob } from "./comicOcrJobState";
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

const getComicTitle = (item: ComicCatalogItemWithProgress) =>
  String(item.title || item.filename || "Untitled comic").trim();

const getComicFormatLabel = (item: ComicCatalogItemWithProgress) =>
  String(item.format || "zip")
    .trim()
    .toUpperCase();

const stateLabel: Record<VisualReadingCardState, string> = {
  continue: "Continue",
  new: "New",
  completed: "Completed",
  unreadable: "Unreadable",
};

const getActionLabel = (state: VisualReadingCardState) =>
  state === "completed"
    ? "Reread"
    : state === "continue"
      ? "Resume"
      : "Start reader";

const getProblemCopy = (item: ComicCatalogItemWithProgress) => {
  const metadata =
    item.metadata && typeof item.metadata === "object" ? item.metadata : {};
  const parts = [
    getVisualReadingProblemText(item),
    typeof metadata.problem_detail === "string"
      ? metadata.problem_detail
      : null,
    typeof metadata.recommended_action === "string"
      ? metadata.recommended_action
      : null,
  ];
  return [
    ...new Set(parts.filter((part): part is string => Boolean(part?.trim()))),
  ].join(" · ");
};

export function ComicLibraryCard({
  item,
  imageAuthToken,
  ocrJob,
  isStartingOcrJob,
  onOpen,
  onStartOcrJob,
}: {
  item: ComicCatalogItemWithProgress;
  imageAuthToken: string | null;
  ocrJob?: ContentOcrJobResponse | null;
  isStartingOcrJob?: boolean;
  onOpen: (item: ComicCatalogItemWithProgress) => void;
  onStartOcrJob: (item: ComicCatalogItemWithProgress) => void;
}) {
  const { colors, surfaces, nativeWindFallbacks } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const title = getComicTitle(item);
  const itemId = getComicItemId(item);
  const pageCount = Number(item.page_count || 0);
  const state = deriveVisualReadingCardState(item);
  const problemText = getProblemCopy(item);
  const progress = getVisualReadingProgressInfo(item);
  const coverUrl = resolveAssetUrl(item.thumbnail_url);
  const imageSource = buildComicImageSource(coverUrl, imageAuthToken);
  const canOpen = Boolean(itemId) && state !== "unreadable";
  const isOcrBusy = Boolean(isStartingOcrJob) || isActiveOcrJob(ocrJob);
  const ocrProgressPercent = Math.max(
    0,
    Math.min(100, Math.round(ocrJob?.progress_percent || 0)),
  );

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
            <Image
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
                  ? "Unreadable archive"
                  : state === "completed"
                    ? "Completed"
                    : `${pageCount} ${pageCount === 1 ? "page" : "pages"}`}
              </Text>
            </View>
            <View
              className="rounded-full border px-2 py-1"
              style={
                problemText
                  ? themedStyles.problemBadge
                  : nativeWindFallbacks.borderDefault
              }
            >
              <Text className="text-text-secondary text-[10px] font-bold uppercase">
                {stateLabel[state]}
              </Text>
            </View>
          </View>

          <Text
            className="text-text-muted mt-3 text-xs leading-5"
            numberOfLines={2}
          >
            {problemText ||
              progress?.label ||
              `${getComicFormatLabel(item)} comic`}
          </Text>

          {progress && state === "continue" ? (
            <View className="mt-3">
              <View className="flex-row items-center justify-between">
                <Text className="text-text-secondary text-[11px] font-bold uppercase">
                  {progress.label}
                </Text>
                <Text className="text-text-muted text-[11px] font-semibold">
                  {progress.percent}%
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
                {getActionLabel(state)}
              </Text>
              <TouchableOpacity
                accessibilityLabel={`Start OCR for ${title}`}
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
                  {getOcrJobLabel(ocrJob)}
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
                    {ocrJob.ready_targets} ready · {ocrJob.no_text_targets} no
                    text · {ocrJob.failed_targets} failed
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

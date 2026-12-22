import { useI18n } from "@noquitlingo/i18n/react";
import { memo, useEffect } from "react";
import { StyleSheet, TouchableOpacity, View } from "react-native";
import { ChromeText as Text } from "../ui/ChromeText";
// Use expo-image (not react-native's bare Image): RN core rejects non-standard
// MIME types like `image/jpg` (some podcast CDNs, notably cloudfront-served
// uploads, serve covers with that MIME instead of `image/jpeg`). The rest of
// the cover surfaces (SourceShelfGrid, PodcastArtworkImage, comic screens)
// already use expo-image -- keep nav covers consistent with them.
import { NavCoverImage as Image } from "../../features/nav/components/NavCoverImage";
import { withTone } from "../../utils/navHelpers";
import { rgbaToken } from "../../styles/tokens";
import { buildSourceCoverImageSource } from "../../features/sources/sourceCoverImage";
import { GeneratedCover, getGeneratedCoverKind } from "../GeneratedCover";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";
import { ForwardArrowIcon } from "../ui/DirectionalIcons";

const navCardStyles = createThemedStyles(({ colors }) => ({
  imageFill: {
    ...StyleSheet.absoluteFill,
    height: "100%",
    width: "100%",
  },
  pillSurface: {
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.85),
  },
  problemBadge: {
    backgroundColor: colors.status.warning,
    borderColor: rgbaToken(colors.status.warningRgb, 0.65),
  },
  progressTrack: {
    backgroundColor: rgbaToken(colors.overlay.whiteRgb, 0.7),
  },
}));

export function SectionHeader({
  title,
  subtitle,
  rightLabel,
}: {
  title: string;
  subtitle: string;
  rightLabel?: string;
}) {
  const { nativeWindFallbacks } = useMobileTheme();
  return (
    <View className="mb-4 mt-7 flex-row items-end justify-between gap-3">
      <View className="flex-1 pr-2">
        <Text className="text-text-primary text-lg font-bold">{title}</Text>
        <Text className="text-text-muted text-xs mt-1">{subtitle}</Text>
      </View>
      {rightLabel ? (
        <View
          className="px-2.5 py-1 rounded-full border border-border-default bg-surface-raised"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-text-muted text-[10px] uppercase font-bold">
            {rightLabel}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

export const CoverCard = memo(function CoverCard({
  title,
  subtitle,
  coverGlyph,
  coverImage,
  toneIndex,
  imageAuthToken,
  typeLabel,
  sourceType,
  formatBadge,
  showTypeLabel = true,
  modeBadge,
  chapterBadge,
  problemLabel,
  progress,
  recyclingKey,
  square,
  showBorder = true,
  onCoverReady,
}: {
  title: string;
  subtitle: string;
  coverGlyph: string;
  coverImage?: string;
  imageAuthToken?: string | null;
  toneIndex: number;
  typeLabel: string;
  sourceType?: string;
  formatBadge?: string;
  showTypeLabel?: boolean;
  modeBadge?: string;
  chapterBadge?: string;
  problemLabel?: string;
  progress?: number;
  recyclingKey?: string;
  square?: boolean;
  showBorder?: boolean;
  onCoverReady?: () => void;
}) {
  const { colors, nativeWindFallbacks } = useMobileTheme();
  const themedNavCardStyles = useThemedStyles(navCardStyles);
  const tone = withTone(toneIndex, colors);
  const imageSource = buildSourceCoverImageSource(coverImage, imageAuthToken, {
    accessTokenQueryFallback: false,
  });
  useEffect(() => {
    if (!coverImage) onCoverReady?.();
  }, [coverImage, onCoverReady]);
  const { formatter } = useI18n();
  const generatedCoverKind = getGeneratedCoverKind(sourceType ?? typeLabel);
  const badgeLabel =
    formatBadge ?? (imageSource && showTypeLabel ? typeLabel : null);
  const pillBorderClass = showBorder ? "border border-border-subtle" : "";
  const progressLabel =
    typeof progress === "number"
      ? formatter.formatNumber(progress / 100, {
          style: "percent",
          maximumFractionDigits: 1,
        })
      : null;

  return (
    <View
      className={`relative w-full overflow-hidden rounded-xl ${
        showBorder ? "border border-border-subtle" : ""
      }`}
      style={{
        aspectRatio: square ? 1 : 2 / 3,
        backgroundColor: imageSource ? tone.base : colors.surface.subtle,
        borderColor: showBorder ? colors.border.subtle : "transparent",
      }}
    >
      {imageSource ? (
        <View
          className="absolute -right-8 -top-8 h-24 w-24 rounded-full"
          style={{ backgroundColor: tone.orb }}
        />
      ) : null}

      {imageSource ? (
        <Image
          source={imageSource}
          cachePolicy="memory-disk"
          contentFit="cover"
          recyclingKey={recyclingKey ?? `${typeLabel}:${title}`}
          style={themedNavCardStyles.imageFill}
          onDisplay={onCoverReady}
        />
      ) : (
        <GeneratedCover
          glyph={coverGlyph}
          kind={generatedCoverKind}
          title={title}
        />
      )}

      <View className="absolute inset-x-2 top-2 flex-row flex-wrap items-start justify-between gap-1">
        {badgeLabel ? (
          <View
            className={`rounded-full px-2 py-1 ${pillBorderClass}`}
            style={[
              themedNavCardStyles.pillSurface,
              showBorder ? nativeWindFallbacks.borderSubtle : undefined,
            ]}
          >
            <Text
              className="text-text-primary text-[9px] font-semibold uppercase"
              numberOfLines={1}
              maxFontSizeMultiplier={1.2}
            >
              {badgeLabel}
            </Text>
          </View>
        ) : (
          <View />
        )}

        {imageSource && (problemLabel || modeBadge || chapterBadge) ? (
          <View className="ms-auto max-w-full items-end">
            {problemLabel ? (
              <View
                className="mb-1 rounded-full border px-2 py-1"
                style={themedNavCardStyles.problemBadge}
              >
                <Text
                  className="text-text-inverse text-[9px] font-black uppercase"
                  numberOfLines={1}
                  maxFontSizeMultiplier={1.2}
                >
                  {problemLabel}
                </Text>
              </View>
            ) : null}
            {modeBadge ? (
              <View
                className={`mb-1 rounded-full px-2 py-1 ${pillBorderClass}`}
                style={[
                  themedNavCardStyles.pillSurface,
                  showBorder ? nativeWindFallbacks.borderSubtle : undefined,
                ]}
              >
                <Text
                  className="text-text-primary text-[9px] font-semibold uppercase"
                  numberOfLines={1}
                  maxFontSizeMultiplier={1.2}
                >
                  {modeBadge}
                </Text>
              </View>
            ) : null}
            {chapterBadge ? (
              <View
                className={`rounded-full px-2 py-1 ${pillBorderClass}`}
                style={[
                  themedNavCardStyles.pillSurface,
                  showBorder ? nativeWindFallbacks.borderSubtle : undefined,
                ]}
              >
                <Text
                  className="text-text-primary text-[9px] font-semibold uppercase"
                  numberOfLines={1}
                  maxFontSizeMultiplier={1.2}
                >
                  {chapterBadge}
                </Text>
              </View>
            ) : null}
          </View>
        ) : null}
      </View>

      {imageSource && typeof progress === "number" ? (
        <View className="absolute inset-x-3 bottom-3 flex-row justify-end">
          <View
            className="rounded-full px-2 py-1"
            style={themedNavCardStyles.pillSurface}
          >
            <Text
              className="text-text-primary text-[10px] font-semibold"
              numberOfLines={1}
              maxFontSizeMultiplier={1.4}
            >
              {progressLabel}
            </Text>
          </View>
        </View>
      ) : null}

      {imageSource && typeof progress === "number" ? (
        <View
          className="absolute left-0 right-0 bottom-0 h-1.5"
          style={themedNavCardStyles.progressTrack}
        >
          <View
            className="h-full bg-action-primary-bg"
            style={{ width: `${Math.max(progress, 4)}%` }}
          />
        </View>
      ) : null}
    </View>
  );
});

export function MiniCoverStack({
  imageAuthToken,
  sources,
}: {
  imageAuthToken?: string | null;
  sources: Array<{
    toneIndex: number;
    coverGlyph: string;
    coverImage?: string;
    title?: string;
    typeLabel?: string;
  }>;
}) {
  const { colors } = useMobileTheme();
  const themedNavCardStyles = useThemedStyles(navCardStyles);
  const previewSources = sources.slice(0, 3);

  return (
    <View className="h-14 w-[104px] flex-row items-end justify-end">
      {previewSources.map((source, idx) => {
        const tone = withTone(source.toneIndex, colors);
        const imageSource = buildSourceCoverImageSource(
          source.coverImage,
          imageAuthToken,
          { accessTokenQueryFallback: false },
        );
        return (
          <View
            key={`${source.coverGlyph}-${idx}`}
            className={`h-14 w-10 rounded-lg overflow-hidden items-center justify-end pb-1.5 ${
              idx > 0 ? "-ml-3" : ""
            }`}
            style={{
              zIndex: 3 - idx,
              opacity: 1 - idx * 0.12,
              backgroundColor: tone.base,
            }}
          >
            {imageSource ? (
              <Image
                source={imageSource}
                contentFit="cover"
                style={themedNavCardStyles.imageFill}
              />
            ) : (
              <GeneratedCover
                compact
                glyph={source.coverGlyph}
                kind={getGeneratedCoverKind(source.typeLabel)}
                title={source.title ?? source.coverGlyph}
              />
            )}
          </View>
        );
      })}
    </View>
  );
}

export type NoHistoryTaskHeroAction = {
  id: string;
  label: string;
  onPress: () => void;
  variant?: "primary" | "secondary";
};

export function NoHistoryTaskHero({
  actions,
  description,
  title,
}: {
  actions: NoHistoryTaskHeroAction[];
  description?: string;
  title?: string | null;
}) {
  const { t } = useI18n();
  const { surfaces, colors, nativeWindFallbacks } = useMobileTheme();
  const [primaryAction, ...secondaryActions] = actions;
  const resolvedTitle =
    title === undefined
      ? t("navigation:dashboard.home.firstSessionTitle")
      : title;
  const resolvedDescription =
    description ?? t("navigation:dashboard.home.oneTapDescription");

  return (
    <View
      className="rounded-[32px] border px-5 py-5"
      style={surfaces.glassCard}
    >
      {resolvedTitle ? (
        <Text className="mb-2 text-text-primary text-2xl font-bold tracking-tight">
          {resolvedTitle}
        </Text>
      ) : null}
      <Text className="text-text-secondary text-sm leading-5">
        {resolvedDescription}
      </Text>

      <View className="mt-4 gap-2">
        {primaryAction ? (
          <TouchableOpacity
            className="rounded-2xl bg-action-primary-bg px-4 py-3.5 flex-row items-center justify-center"
            onPress={primaryAction.onPress}
          >
            <Text className="text-text-inverse text-sm font-semibold me-1.5">
              {primaryAction.label}
            </Text>
            <ForwardArrowIcon size={14} color={colors.text.inverse} />
          </TouchableOpacity>
        ) : null}

        {secondaryActions.length > 0 ? (
          <View className="flex-row gap-2">
            {secondaryActions.map((action) => (
              <TouchableOpacity
                key={action.id}
                className="flex-1 rounded-2xl border border-border-default bg-surface-raised px-3 py-2.5 items-center"
                style={nativeWindFallbacks.borderDefault}
                onPress={action.onPress}
              >
                <Text className="text-text-secondary text-xs font-semibold">
                  {action.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        ) : null}
      </View>
    </View>
  );
}

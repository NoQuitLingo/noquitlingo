import {
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
// Use expo-image (not react-native's bare Image): RN core rejects non-standard
// MIME types like `image/jpg` (some podcast CDNs, notably cloudfront-served
// uploads, serve covers with that MIME instead of `image/jpeg`). The rest of
// the cover surfaces (SourceShelfGrid, PodcastArtworkImage, comic screens)
// already use expo-image -- keep nav covers consistent with them.
import { Image } from "expo-image";
import { ArrowRight, Compass } from "lucide-react-native";
import { withTone } from "../../utils/navHelpers";
import { surfaceStyles } from "../../styles/surfaces";
import { nativeWindFallbacks } from "../../styles/nativeWindFallbacks";
import { colorTokens, rgbaToken } from "../../styles/tokens";
import { buildSourceCoverImageSource } from "../../features/sources/sourceCoverImage";

const navCardStyles = StyleSheet.create({
  fallbackTitleOverlay: {
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.8),
  },
  imageFill: {
    ...StyleSheet.absoluteFillObject,
    height: "100%",
    width: "100%",
  },
  pillSurfaceStrong: {
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.9),
  },
  pillSurface: {
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.85),
  },
  problemBadge: {
    backgroundColor: colorTokens.status.warning,
    borderColor: rgbaToken(colorTokens.status.warningRgb, 0.65),
  },
  progressTrack: {
    backgroundColor: rgbaToken(colorTokens.overlay.whiteRgb, 0.7),
  },
});

export function SectionHeader({
  title,
  subtitle,
  rightLabel,
}: {
  title: string;
  subtitle: string;
  rightLabel?: string;
}) {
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

export function CoverCard({
  title,
  subtitle,
  coverGlyph,
  coverImage,
  toneIndex,
  imageAuthToken,
  typeLabel,
  modeBadge,
  chapterBadge,
  problemLabel,
  progress,
  square,
  showBorder = true,
}: {
  title: string;
  subtitle: string;
  coverGlyph: string;
  coverImage?: string;
  imageAuthToken?: string | null;
  toneIndex: number;
  typeLabel: string;
  modeBadge?: string;
  chapterBadge?: string;
  problemLabel?: string;
  progress?: number;
  square?: boolean;
  showBorder?: boolean;
}) {
  const tone = withTone(toneIndex);
  const imageSource = buildSourceCoverImageSource(coverImage, imageAuthToken);
  const pillBorderClass = showBorder ? "border border-border-subtle" : "";
  const progressLabel =
    typeof progress === "number"
      ? Number.isInteger(progress)
        ? String(progress)
        : progress.toFixed(1)
      : null;

  return (
    <View
      className={`relative w-full overflow-hidden rounded-xl ${
        showBorder ? "border border-border-subtle" : ""
      }`}
      style={{
        aspectRatio: square ? 1 : 2 / 3,
        backgroundColor: tone.base,
        borderColor: showBorder ? colorTokens.border.subtle : "transparent",
      }}
    >
      <View
        className="absolute -right-8 -top-8 h-24 w-24 rounded-full"
        style={{ backgroundColor: tone.orb }}
      />

      {imageSource ? (
        <Image
          source={imageSource}
          contentFit="cover"
          style={navCardStyles.imageFill}
        />
      ) : (
        <View
          className="absolute inset-x-2 top-8 rounded-lg px-2 py-2"
          style={navCardStyles.fallbackTitleOverlay}
        >
          <Text
            className="text-text-primary text-[11px] font-bold"
            numberOfLines={2}
          >
            {title}
          </Text>
          <Text className="text-text-muted text-[9px] mt-1" numberOfLines={1}>
            {subtitle}
          </Text>
        </View>
      )}

      <View className="absolute inset-x-2 top-2 flex-row items-start justify-between gap-2">
        <View
          className={`rounded-full px-2 py-1 ${pillBorderClass}`}
          style={[
            navCardStyles.pillSurfaceStrong,
            showBorder ? nativeWindFallbacks.borderSubtle : undefined,
          ]}
        >
          <Text className="text-text-primary text-[9px] font-bold uppercase">
            {typeLabel}
          </Text>
        </View>

        {(problemLabel || modeBadge || chapterBadge) && (
          <View className="items-end">
            {problemLabel ? (
              <View
                className="mb-1 rounded-full border px-2 py-1"
                style={navCardStyles.problemBadge}
              >
                <Text className="text-text-inverse text-[9px] font-black uppercase">
                  {problemLabel}
                </Text>
              </View>
            ) : null}
            {modeBadge ? (
              <View
                className={`mb-1 rounded-full px-2 py-1 ${pillBorderClass}`}
                style={[
                  navCardStyles.pillSurface,
                  showBorder ? nativeWindFallbacks.borderSubtle : undefined,
                ]}
              >
                <Text className="text-text-muted text-[9px] font-bold uppercase">
                  {modeBadge}
                </Text>
              </View>
            ) : null}
            {chapterBadge ? (
              <View
                className={`rounded-full px-2 py-1 ${pillBorderClass}`}
                style={[
                  navCardStyles.pillSurface,
                  showBorder ? nativeWindFallbacks.borderSubtle : undefined,
                ]}
              >
                <Text className="text-text-muted text-[9px] font-bold uppercase">
                  {chapterBadge}
                </Text>
              </View>
            ) : null}
          </View>
        )}
      </View>

      <View className="absolute inset-x-3 bottom-3 flex-row items-end justify-between">
        <Text className="text-text-primary text-xl font-bold">
          {coverGlyph}
        </Text>
        {typeof progress === "number" ? (
          <View
            className="rounded-full px-2 py-1"
            style={navCardStyles.pillSurface}
          >
            <Text className="text-text-secondary text-[10px] font-bold">
              {progressLabel}%
            </Text>
          </View>
        ) : null}
      </View>

      {typeof progress === "number" ? (
        <View
          className="absolute left-0 right-0 bottom-0 h-1.5"
          style={navCardStyles.progressTrack}
        >
          <View
            className="h-full bg-action-primary-bg"
            style={{ width: `${Math.max(progress, 4)}%` }}
          />
        </View>
      ) : null}
    </View>
  );
}

export function MiniCoverStack({
  imageAuthToken,
  sources,
}: {
  imageAuthToken?: string | null;
  sources: Array<{
    toneIndex: number;
    coverGlyph: string;
    coverImage?: string;
  }>;
}) {
  const previewSources = sources.slice(0, 3);

  return (
    <View className="h-14 w-[104px] flex-row items-end justify-end">
      {previewSources.map((source, idx) => {
        const tone = withTone(source.toneIndex);
        const imageSource = buildSourceCoverImageSource(
          source.coverImage,
          imageAuthToken,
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
                style={navCardStyles.imageFill}
              />
            ) : null}
            <Text className="text-[9px] font-bold text-text-primary">
              {source.coverGlyph}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

export function NoHistoryTaskHero({
  onStartReading,
  onStartPodcast,
  onStartAudiobook,
  onOpenDiscover,
}: {
  onStartReading: () => void;
  onStartPodcast: () => void;
  onStartAudiobook: () => void;
  onOpenDiscover: () => void;
}) {
  return (
    <View
      className="rounded-[32px] border px-5 py-5"
      style={surfaceStyles.glassCard}
    >
      <Text className="text-text-primary text-2xl font-bold tracking-tight">
        Start your first 5-minute session
      </Text>
      <Text className="text-text-secondary text-sm mt-2 leading-5">
        One tap opens the real learning workspace.
      </Text>

      <Text className="text-text-primary text-[10px] mt-4 uppercase font-bold">
        Quick actions
      </Text>
      <View className="mt-2 gap-2">
        <TouchableOpacity
          className="rounded-2xl bg-action-primary-bg px-4 py-3.5 flex-row items-center justify-center"
          onPress={onStartReading}
        >
          <Text className="text-text-inverse text-sm font-semibold mr-1.5">
            Start Reading
          </Text>
          <ArrowRight size={14} color={colorTokens.text.inverse} />
        </TouchableOpacity>

        <View className="flex-row gap-2">
          <TouchableOpacity
            className="flex-1 rounded-2xl border border-border-default bg-surface-raised px-3 py-2.5 items-center"
            style={nativeWindFallbacks.borderDefault}
            onPress={onStartPodcast}
          >
            <Text className="text-text-secondary text-xs font-semibold">
              Start Podcast
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            className="flex-1 rounded-2xl border border-border-default bg-surface-raised px-3 py-2.5 items-center"
            style={nativeWindFallbacks.borderDefault}
            onPress={onStartAudiobook}
          >
            <Text className="text-text-secondary text-xs font-semibold">
              Start Audiobook
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      <View
        className="mt-4 border-t border-border-default pt-3"
        style={nativeWindFallbacks.borderTopDefault}
      >
        <Text className="text-text-muted text-[10px] uppercase font-bold">
          Discover sources first
        </Text>
        <TouchableOpacity
          className="mt-2 rounded-2xl border border-border-default bg-surface-raised px-3 py-3"
          style={nativeWindFallbacks.borderDefault}
          onPress={onOpenDiscover}
        >
          <View className="flex-row items-center">
            <Compass size={14} color={colorTokens.text.secondary} />
            <Text className="text-text-primary text-sm font-semibold ml-1.5">
              Find something to learn
            </Text>
            <ArrowRight
              size={13}
              color={colorTokens.text.secondary}
              style={{ marginLeft: 6 }}
            />
          </View>
          <Text className="text-text-muted text-xs mt-1">
            Explore reading, podcasts, and audiobooks
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

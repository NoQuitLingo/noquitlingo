import { Text, View } from "react-native";
import { Cloud } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import type { Media3PodcastPlaybackCacheInfo } from "../podcast/media3Audio";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";

type CacheUsage = Pick<
  Media3PodcastPlaybackCacheInfo,
  "available" | "sizeBytes" | "maxSizeBytes"
>;

export function PodcastPlaybackCacheSummary({
  cacheInfo,
  busy,
}: {
  cacheInfo: CacheUsage | null;
  busy?: boolean;
}) {
  const { t, formatter } = useI18n();
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const usagePercent =
    cacheInfo?.available && cacheInfo.maxSizeBytes > 0
      ? Math.min(
          100,
          Math.max(0, (cacheInfo.sizeBytes / cacheInfo.maxSizeBytes) * 100),
        )
      : null;
  const summary =
    busy || !cacheInfo
      ? t("settings:podcast.cache.checking")
      : cacheInfo.available
        ? t("settings:podcast.cache.usage", {
            used: formatter.formatFileSize(cacheInfo.sizeBytes),
            maximum: formatter.formatFileSize(cacheInfo.maxSizeBytes),
          })
        : t("settings:podcast.cache.unavailable");

  return (
    <View className="flex-row flex-wrap items-center gap-x-3 gap-y-2">
      <View className="max-w-full flex-row items-center gap-3">
        <Cloud size={20} color={colors.text.muted} accessible={false} />
        <Text className="shrink font-semibold text-text-primary">
          {t("settings:podcast.cache.title")}
        </Text>
      </View>
      <View className="ms-auto max-w-full flex-row items-center gap-2">
        {usagePercent !== null ? (
          <View aria-hidden style={themedStyles.track}>
            <View style={[themedStyles.fill, { width: `${usagePercent}%` }]} />
          </View>
        ) : null}
        <Text className="shrink text-xs font-bold text-text-secondary">
          {summary}
        </Text>
      </View>
    </View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  track: {
    backgroundColor: colors.border.subtle,
    borderRadius: 999,
    height: 8,
    overflow: "hidden",
    width: 48,
  },
  fill: {
    alignSelf: "flex-start",
    backgroundColor: colors.text.primary,
    borderRadius: 999,
    height: "100%",
  },
}));

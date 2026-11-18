import { StyleSheet, View } from "react-native";
import { ListMusic } from "lucide-react-native";

import { rgbaToken } from "../../styles/tokens";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { PodcastArtworkImage } from "./PodcastArtworkImage";

export function PodcastPlaylistCoverStack({
  coverImageUrls = [],
  compact = false,
  cacheOnly = false,
}: {
  coverImageUrls?: readonly string[];
  compact?: boolean;
  cacheOnly?: boolean;
}) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const visibleCoverUrls = [...new Set(coverImageUrls.map((url) => url.trim()))]
    .filter(Boolean)
    .slice(0, 3);
  const [frontCover, middleCover, backCover] = visibleCoverUrls;
  const coverCount = visibleCoverUrls.length;
  const fallbackIconSize = compact ? 20 : 28;

  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={themedStyles.coverStack}
    >
      {backCover ? (
        <View style={[themedStyles.coverLayer, themedStyles.coverBack]}>
          <PodcastArtworkImage
            style={themedStyles.artwork}
            fallbackIconSize={fallbackIconSize}
            testID={`playlist-cover-${backCover}`}
            uri={backCover}
            cacheOnly={cacheOnly}
            revealOnDisplay={!compact}
          />
        </View>
      ) : null}
      {middleCover ? (
        <View
          style={[
            themedStyles.coverLayer,
            coverCount === 2 ? themedStyles.coverTwoBack : null,
          ]}
        >
          <PodcastArtworkImage
            style={themedStyles.artwork}
            fallbackIconSize={fallbackIconSize}
            testID={`playlist-cover-${middleCover}`}
            uri={middleCover}
            cacheOnly={cacheOnly}
            revealOnDisplay={!compact}
          />
        </View>
      ) : null}
      {frontCover ? (
        <View
          key="artwork"
          style={[
            themedStyles.coverLayer,
            coverCount === 2
              ? themedStyles.coverTwoFront
              : coverCount === 3
                ? themedStyles.coverFront
                : null,
          ]}
        >
          <PodcastArtworkImage
            style={themedStyles.artwork}
            fallbackIconSize={fallbackIconSize}
            testID={`playlist-cover-${frontCover}`}
            uri={frontCover}
            cacheOnly={cacheOnly}
            revealOnDisplay={!compact}
          />
        </View>
      ) : (
        <View
          key="placeholder"
          testID="playlist-cover-placeholder"
          style={[themedStyles.coverLayer, themedStyles.coverFallback]}
        >
          <ListMusic size={compact ? 22 : 32} color={colors.text.muted} />
        </View>
      )}
    </View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  coverStack: {
    flex: 1,
  },
  coverLayer: {
    ...StyleSheet.absoluteFill,
    backgroundColor: rgbaToken(colors.surface.raisedRgb, 1),
    borderColor: colors.border.default,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: colors.text.primary,
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.12,
    shadowRadius: 5,
    elevation: 2,
    transformOrigin: "center bottom",
  },
  coverFallback: {
    alignItems: "center",
    justifyContent: "center",
  },
  artwork: {
    borderRadius: 11,
    height: "100%",
    width: "100%",
  },
  coverBack: {
    transform: [{ translateX: 2 }, { rotate: "6deg" }] as const,
  },
  coverFront: {
    transform: [{ translateX: -2 }, { rotate: "-6deg" }] as const,
  },
  coverTwoBack: {
    transform: [{ translateX: 3 }, { rotate: "5deg" }] as const,
  },
  coverTwoFront: {
    transform: [{ translateX: -3 }, { rotate: "-5deg" }] as const,
  },
}));

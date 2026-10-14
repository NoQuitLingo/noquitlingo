import { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, View, type ViewStyle } from "react-native";
import Animated, {
  useAnimatedStyle,
  type SharedValue,
} from "react-native-reanimated";
import type { SourceShelfItem, SourceType } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import { CachedCoverImage } from "../../../components/CachedCoverImage";
import {
  GeneratedCover,
  getGeneratedCoverKind,
  getGeneratedCoverLabel,
} from "../../../components/GeneratedCover";
import { useMobileTheme } from "../../../theme/mobileThemeContext";
import { radiusTokens, rgbaToken } from "../../../styles/tokens";
import { buildSourceCoverImageSource } from "../sourceCoverImage";
import { resolveSourceListCoverUrl } from "../sourceCoverUrl";
import { getBookMonogram } from "../screens/SourcesScreen.helpers";
import type { CoverArtwork } from "./bookModeLayout";
import { BookTiltSpike } from "./BookTilt.spike";

/** One cover owner. Decorative native layers have no domain or navigation work. */
export function AnimatedBook({
  item,
  activeSourceType,
  imageAuthToken,
  width,
  depth,
  reducedMotion,
  interactive = false,
  interactionEnabled = true,
  onInteractionChange,
  onArtworkReady,
}: {
  item: SourceShelfItem;
  activeSourceType?: SourceType;
  imageAuthToken: string | null;
  width: number;
  depth: SharedValue<number>;
  reducedMotion: boolean;
  interactive?: boolean;
  interactionEnabled?: boolean;
  onInteractionChange?: (active: boolean) => void;
  onArtworkReady: (artwork: CoverArtwork) => void;
}) {
  const { colors, shadows } = useMobileTheme();
  const thickness = Math.min(7, Math.max(4, width * 0.03));
  const { t } = useI18n();
  const url = resolveSourceListCoverUrl(item);
  const source = buildSourceCoverImageSource(url, imageAuthToken, {
    accessTokenQueryFallback: false,
  });
  const [displayed, setDisplayed] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const displayedRef = useRef(false);
  const kind =
    item.source_format?.trim().toLowerCase() === "pdf"
      ? "pdf"
      : getGeneratedCoverKind(activeSourceType);
  const callbacks = useRef(onArtworkReady);
  callbacks.current = onArtworkReady;
  useEffect(() => {
    // Publish fallback readiness only after its artwork has been committed.
    if (!source || unavailable) callbacks.current("generated");
  }, [Boolean(source), unavailable]);
  const onDisplay = useCallback(() => {
    displayedRef.current = true;
    setDisplayed(true);
    callbacks.current("image");
  }, []);
  const onSettled = useCallback(() => {
    // A denial/unavailable managed cover is NOT successful artwork display.
    if (!displayedRef.current) setUnavailable(true);
  }, []);
  const tilt = useAnimatedStyle((): ViewStyle => ({
    transform: [
      { perspective: 900 },
      { rotateY: `${-12 * (reducedMotion ? 1 : depth.value)}deg` },
    ],
  }));
  const layers = useAnimatedStyle(() => ({
    opacity: reducedMotion ? 1 : depth.value,
  }));
  const pageDepth = useAnimatedStyle(() => ({
    transform: [{ translateX: thickness * (reducedMotion ? 1 : depth.value) }],
  }));
  const generatedArtwork = (
    <GeneratedCover
      maxFontSizeMultiplier={1}
      glyph={getBookMonogram(item.title)}
      kind={kind}
      label={getGeneratedCoverLabel(kind, t)}
      title={item.title}
    />
  );
  const artwork = (
    <>
      {!displayed && (!interactive || !source || unavailable)
        ? generatedArtwork
        : null}
      {source ? (
        <CachedCoverImage
          source={source}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          recyclingKey={url}
          transition={0}
          onDisplay={onDisplay}
          onSettled={onSettled}
        />
      ) : null}
    </>
  );
  if (interactive) {
    return (
      <BookTiltSpike
        width={width}
        depth={depth}
        enabled={interactionEnabled}
        reducedMotion={reducedMotion}
        onInteractionChange={onInteractionChange}
        spineArtwork={
          displayed && source ? (
            <CachedCoverImage
              source={source}
              cacheOnly
              style={StyleSheet.absoluteFill}
              contentFit="cover"
              transition={0}
            />
          ) : !source || unavailable ? (
            generatedArtwork
          ) : null
        }
      >
        {artwork}
      </BookTiltSpike>
    );
  }
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width, height: width * 1.5 }}
    >
      <Animated.View style={[StyleSheet.absoluteFill, tilt]}>
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            styles.shadow,
            shadows.soft,
            { backgroundColor: colors.surface.card },
            layers,
          ]}
        />
        <Animated.View
          style={[
            styles.page,
            {
              backgroundColor: colors.overlay.white,
              borderColor: colors.border.default,
            },
            pageDepth,
            layers,
          ]}
        />
        <View
          style={[
            styles.face,
            {
              backgroundColor: colors.surface.subtle,
            },
          ]}
        >
          {artwork}
        </View>
        <Animated.View
          style={[
            styles.spine,
            { backgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.16) },
            layers,
          ]}
        />
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  face: {
    ...StyleSheet.absoluteFill,
    borderRadius: radiusTokens.sm,
    overflow: "hidden",
  },
  page: {
    ...StyleSheet.absoluteFill,
    top: 2,
    bottom: 2,
    borderRadius: radiusTokens.sm,
    borderWidth: StyleSheet.hairlineWidth,
  },
  spine: {
    position: "absolute",
    top: 1,
    bottom: 1,
    left: 1,
    width: 3,
    borderRadius: radiusTokens.sm,
  },
  shadow: { borderRadius: radiusTokens.sm },
});

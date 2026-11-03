import { useEffect } from "react";
import { StyleSheet } from "react-native";
import {
  Canvas,
  Group as CanvasGroup,
  ImageShader,
  Path as CanvasPath,
  RoundedRect,
  Shadow,
} from "@shopify/react-native-skia";
import {
  useDerivedValue,
  type DerivedValue,
  type SharedValue,
} from "react-native-reanimated";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { rgbaToken } from "../../styles/tokens";
import { MiniPlayerBloomMaterial } from "./MiniPlayerBloomMaterial";
import { useMiniPlayerArtworkImage } from "./useMiniPlayerArtworkImage";
import type { MiniPlayerEdgeArtwork } from "./miniPlayerEdgeArtwork";
import {
  MINI_PLAYER_EDGE_COVER_SIZE,
  getMiniPlayerOverlayShadowOpacity,
} from "./miniPlayerDockGeometry";
import {
  getMiniPlayerEdgeRipple,
  getMiniPlayerLiquidCover,
  MINI_PLAYER_EDGE_PADDING,
  type MiniPlayerLiquidConnection,
  type MiniPlayerLiquidPose,
} from "./miniPlayerLiquidGeometry";

/** Draw only the current owner's material: admitted local files, or already
 * displayed memory-only bytes. Inline bytes never enter a URI loader/disk cache.
 * The identity-keyed parent retires the canvas with its display lease. */
export function MiniPlayerEdgeConnection({
  artwork,
  connection,
  pose,
  artworkReady,
  coverOpacity,
  playing,
}: {
  artwork: MiniPlayerEdgeArtwork;
  connection: DerivedValue<MiniPlayerLiquidConnection>;
  pose: DerivedValue<MiniPlayerLiquidPose>;
  artworkReady: SharedValue<boolean>;
  coverOpacity: DerivedValue<number>;
  playing: boolean;
}) {
  const { colors, colorScheme } = useMobileTheme();
  const image = useMiniPlayerArtworkImage(artwork);
  useEffect(() => {
    // Native artwork stays mounted for measurement and is the decode fallback.
    // Once ready, this canvas owns both the visible cover and its glass. Native
    // transforms can present on a different frame from Skia during a reversal.
    artworkReady.value = Boolean(image);
    return () => {
      artworkReady.value = false;
    };
  }, [artworkReady, image]);
  const silhouette = useDerivedValue(
    () => connection.value?.silhouette ?? getMiniPlayerLiquidCover(pose.value),
  );
  const lift = useDerivedValue(() => pose.value.progress);
  const imageRect = useDerivedValue(() => {
    const value = pose.value;
    return {
      x: value.x - value.halfWidth,
      y: value.y - value.halfHeight,
      width: value.halfWidth * 2,
      height: value.halfHeight * 2,
    };
  });
  const glassClip = useDerivedValue(() => {
    const value = pose.value;
    return {
      rect: {
        x: value.expandedLeft + 1 + value.surfaceOffsetX,
        y: value.y - MINI_PLAYER_EDGE_COVER_SIZE / 2,
        width: Math.max(0, value.expandedWidth - 2),
        height: MINI_PLAYER_EDGE_COVER_SIZE,
      },
      rx: 15,
      ry: 15,
    };
  });
  const glassRect = useDerivedValue(() => ({
    rect: {
      x:
        imageRect.value.x - (MINI_PLAYER_EDGE_COVER_SIZE - pose.value.size) / 2,
      y: glassClip.value.rect.y,
      width: glassClip.value.rect.width,
      height: MINI_PLAYER_EDGE_COVER_SIZE,
    },
    rx: 15,
    ry: 15,
  }));
  const glassShadowOpacity = useDerivedValue(() =>
    getMiniPlayerOverlayShadowOpacity(pose.value.progress),
  );
  const glassShadowRect = useDerivedValue(() => {
    const plate = glassRect.value.rect;
    const clip = glassClip.value.rect;
    const left = Math.max(plate.x, clip.x);
    const right = Math.min(plate.x + plate.width, clip.x + clip.width);
    return {
      rect: { ...plate, x: left, width: Math.max(0, right - left) },
      rx: 15,
      ry: 15,
    };
  });
  if (!image) return null;
  return (
    <Canvas
      style={StyleSheet.absoluteFill}
      pointerEvents="none"
      accessible={false}
    >
      <CanvasGroup transform={[{ translateY: MINI_PLAYER_EDGE_PADDING }]}>
        {/* Cast outside the glass clip so the resting plate separates from a
            white page. Retire this small lift before it can trail the dock. */}
        <CanvasGroup opacity={glassShadowOpacity}>
          <RoundedRect rect={glassShadowRect}>
            <Shadow
              dx={0}
              dy={2}
              blur={4}
              color={rgbaToken(
                colors.overlay.scrimRgb,
                colorScheme === "dark" ? 0.28 : 0.12,
              )}
              shadowOnly
            />
          </RoundedRect>
        </CanvasGroup>
        {/* Keep the glass at full height while the expanded cover sits slightly
            inset. Both still travel in one draw through the fixed viewport. */}
        <CanvasGroup clip={glassClip}>
          {/* Opaque Afterglow and cover-derived Bloom share the accepted
              geometry. The existing viewport still owns folding and handoff. */}
          <MiniPlayerBloomMaterial
            image={image}
            rect={glassRect}
            cover={imageRect}
            playing={playing}
            surfaceColor={colors.surface.canvas}
            surfaceRgb={colors.surface.canvasRgb}
          />
        </CanvasGroup>
        {/* During a return the plate above can paint, but the floating cover
            remains the sole image owner until it lands. */}
        <CanvasGroup opacity={coverOpacity}>
          {/* Only the cover+liquid silhouette casts the dock's compact shadow.
              A broad glass shadow would linger to its left after folding. */}
          <CanvasGroup opacity={lift}>
            <CanvasPath path={silhouette}>
              <Shadow
                dx={0}
                dy={5}
                blur={5}
                color={rgbaToken(
                  colors.overlay.scrimRgb,
                  colorScheme === "dark" ? 0.5 : 0.25,
                )}
                shadowOnly
              />
            </CanvasPath>
          </CanvasGroup>
          <CanvasPath path={silhouette} color={colors.surface.mediaCanvas} />
          <CanvasPath path={silhouette}>
            {/* One texture and one outer clip for cover and wet connection:
                no internal clip seam or independently moving duplicate. */}
            <ImageShader
              image={image}
              rect={imageRect}
              fit="cover"
              tx="clamp"
              ty="clamp"
            />
          </CanvasPath>
        </CanvasGroup>
      </CanvasGroup>
    </Canvas>
  );
}

export function MiniPlayerEdgeRipple({
  pose,
  age,
  strength,
}: {
  pose: DerivedValue<MiniPlayerLiquidPose>;
  age: SharedValue<number>;
  strength: SharedValue<number>;
}) {
  const { colors } = useMobileTheme();
  const path = useDerivedValue(
    () =>
      getMiniPlayerEdgeRipple(pose.value, age.value, strength.value) || "M 0 0",
  );
  return (
    <Canvas
      style={StyleSheet.absoluteFill}
      pointerEvents="none"
      accessible={false}
    >
      <CanvasGroup transform={[{ translateY: MINI_PLAYER_EDGE_PADDING }]}>
        <CanvasPath path={path} color={colors.surface.mediaCanvas} />
      </CanvasGroup>
    </Canvas>
  );
}

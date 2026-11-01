import { useEffect, useMemo } from "react";
import { StyleSheet } from "react-native";
import {
  AlphaType,
  Canvas,
  ColorType,
  Group as CanvasGroup,
  ImageShader,
  LinearGradient,
  Path as CanvasPath,
  RoundedRect,
  Shadow,
  Skia,
  useImage,
  type SkImage,
  type SkPaint,
  type SkSurface,
} from "@shopify/react-native-skia";
import {
  useDerivedValue,
  type DerivedValue,
  type SharedValue,
} from "react-native-reanimated";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { rgbaToken } from "../../styles/tokens";
import type { MiniPlayerEdgeArtwork } from "./miniPlayerEdgeArtwork";
import { MINI_PLAYER_EDGE_COVER_SIZE } from "./miniPlayerDockGeometry";
import {
  getMiniPlayerColorEcho,
  getMiniPlayerOverlayShadowOpacity,
  MINI_PLAYER_COLOR_ECHO_WIDTH,
} from "./miniPlayerColorEcho";
import {
  getMiniPlayerEdgeRipple,
  getMiniPlayerLiquidCover,
  MINI_PLAYER_EDGE_PADDING,
  type MiniPlayerLiquidConnection,
  type MiniPlayerLiquidPose,
} from "./miniPlayerLiquidGeometry";

/** Sample only the admitted, already-decoded image. The 12x12 raster bounds
 * readback/allocation and never creates another URI loader or persistent copy. */
function readArtworkPalette(image: SkImage | null): Uint8Array | null {
  if (!image) return null;
  let surface: SkSurface | null = null;
  let snapshot: SkImage | null = null;
  let paint: SkPaint | null = null;
  try {
    surface = Skia.Surface.Make(12, 12);
    if (!surface) return null;
    paint = Skia.Paint();
    surface
      .getCanvas()
      .drawImageRect(
        image,
        Skia.XYWHRect(0, 0, image.width(), image.height()),
        Skia.XYWHRect(0, 0, 12, 12),
        paint,
      );
    surface.flush();
    snapshot = surface.makeImageSnapshot();
    const pixels = snapshot.readPixels(0, 0, {
      width: 12,
      height: 12,
      colorType: ColorType.RGBA_8888,
      alphaType: AlphaType.Unpremul,
    });
    return pixels instanceof Uint8Array ? pixels : null;
  } catch {
    // Color is optional decoration; keep the opaque theme surface on failure.
    return null;
  } finally {
    snapshot?.dispose();
    paint?.dispose();
    surface?.dispose();
  }
}

/** Draw only the current owner's material: admitted local files, or already
 * displayed memory-only bytes. Inline bytes never enter a URI loader/disk cache.
 * The identity-keyed parent retires the canvas with its display lease. */
export function MiniPlayerEdgeConnection({
  artwork,
  connection,
  pose,
  artworkReady,
  coverOpacity,
}: {
  artwork: MiniPlayerEdgeArtwork;
  connection: DerivedValue<MiniPlayerLiquidConnection>;
  pose: DerivedValue<MiniPlayerLiquidPose>;
  artworkReady: SharedValue<boolean>;
  coverOpacity: DerivedValue<number>;
}) {
  const { colors, colorScheme } = useMobileTheme();
  const fileImage = useImage(
    artwork.kind === "retained-file" && artwork.uri.startsWith("file://")
      ? artwork.uri
      : null,
  );
  const encoded = artwork.kind === "display-bytes" ? artwork.base64 : null;
  const memoryImage = useMemo(() => {
    if (!encoded) return null;
    try {
      return Skia.Image.MakeImageFromEncoded(Skia.Data.fromBase64(encoded));
    } catch {
      return null;
    }
  }, [encoded]);
  const image = memoryImage ?? fileImage;
  const palette = useMemo(() => readArtworkPalette(image), [image]);
  const glassColors = useMemo(
    () => [
      getMiniPlayerColorEcho(
        palette,
        Skia.Color(colors.surface.card),
        colorScheme === "dark",
      ),
      colors.surface.card,
    ],
    [palette, colors.surface.card, colorScheme],
  );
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
  const echoStart = useDerivedValue(() => ({
    x: glassRect.value.rect.x,
    y: glassRect.value.rect.y,
  }));
  const echoEnd = useDerivedValue(() => ({
    x: glassRect.value.rect.x + MINI_PLAYER_COLOR_ECHO_WIDTH,
    y: glassRect.value.rect.y,
  }));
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
          {/* Two opaque colors: the artwork echo ends before the title. Keep
              the original moving plate/clip; no new fold or shadow owner. */}
          <RoundedRect rect={glassRect}>
            <LinearGradient
              start={echoStart}
              end={echoEnd}
              colors={glassColors}
            />
          </RoundedRect>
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

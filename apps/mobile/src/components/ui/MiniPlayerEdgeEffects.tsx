import { useEffect, useMemo } from "react";
import { StyleSheet } from "react-native";
import {
  Canvas,
  Group as CanvasGroup,
  ImageShader,
  Path as CanvasPath,
  Shadow,
  Skia,
  useImage,
} from "@shopify/react-native-skia";
import {
  useDerivedValue,
  type DerivedValue,
  type SharedValue,
} from "react-native-reanimated";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { rgbaToken } from "../../styles/tokens";
import type { MiniPlayerEdgeArtwork } from "./miniPlayerEdgeArtwork";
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
}: {
  artwork: MiniPlayerEdgeArtwork;
  connection: DerivedValue<MiniPlayerLiquidConnection>;
  pose: DerivedValue<MiniPlayerLiquidPose>;
  artworkReady: SharedValue<boolean>;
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
  useEffect(() => {
    // Native artwork stays mounted for measurement and is the decode fallback.
    // Once ready, this canvas owns the entire visible cover, not a second copy
    // that may present one frame behind the native transform during a reversal.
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
  if (!image) return null;
  return (
    <Canvas
      style={StyleSheet.absoluteFill}
      pointerEvents="none"
      accessible={false}
    >
      <CanvasGroup transform={[{ translateY: MINI_PLAYER_EDGE_PADDING }]}>
        {/* One filled silhouette casts the attachment's shadow. Separate cover
            shadows leave a rounded seam through the middle of the liquid. */}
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
          {/* One texture and one outer clip for both cover and wet connection:
              no internal native clip seam and no independently moving duplicate. */}
          <ImageShader
            image={image}
            rect={imageRect}
            fit="cover"
            tx="clamp"
            ty="clamp"
          />
        </CanvasPath>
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

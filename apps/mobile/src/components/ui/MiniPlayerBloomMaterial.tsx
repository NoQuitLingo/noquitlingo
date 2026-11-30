import { useEffect, useMemo, useState } from "react";
import { AccessibilityInfo, AppState } from "react-native";
import {
  AlphaType,
  ColorType,
  ImageShader,
  RoundedRect,
  Shader,
  Skia,
  type SkImage,
  type SkRect,
  type SkRRect,
} from "@shopify/react-native-skia";
import {
  useDerivedValue,
  useFrameCallback,
  useReducedMotion,
  useSharedValue,
  type DerivedValue,
} from "react-native-reanimated";
import {
  BLOOM_SKSL,
  getBloomPalette,
  getBloomTextureSize,
  MINI_PLAYER_BLOOM_INITIAL_TIME,
  MINI_PLAYER_BLOOM_STRENGTH,
} from "@lumoralingo/shared/mini-player-bloom";

let bloomEffect: ReturnType<typeof Skia.RuntimeEffect.Make> | undefined;
function getEffect() {
  if (bloomEffect === undefined) {
    try {
      bloomEffect = Skia.RuntimeEffect.Make(BLOOM_SKSL);
    } catch {
      bloomEffect = null;
    }
  }
  return bloomEffect;
}

function thumbnail(image: SkImage, width: number, height: number) {
  const surface = Skia.Surface.Make(width, height);
  if (!surface) return null;
  try {
    surface.getCanvas().clear(Skia.Color("transparent"));
    surface
      .getCanvas()
      .drawImageRect(
        image,
        Skia.XYWHRect(0, 0, image.width(), image.height()),
        Skia.XYWHRect(0, 0, width, height),
        Skia.Paint(),
      );
    surface.flush();
    return surface.makeImageSnapshot();
  } finally {
    surface.dispose();
  }
}

/** Only samples the owning player's admitted image; no additional URI fetch or
 * persistence. Small CPU thumbnails are prepared once, outside the frame loop. */
function prepareArtwork(image: SkImage) {
  try {
    const sample = thumbnail(image, 24, 24);
    if (!sample) return null;
    let pixels: ReturnType<SkImage["readPixels"]>;
    try {
      pixels = sample.readPixels(0, 0, {
        width: 24,
        height: 24,
        colorType: ColorType.RGBA_8888,
        alphaType: AlphaType.Unpremul,
      });
    } finally {
      sample.dispose();
    }
    if (!pixels) return null;
    const size = getBloomTextureSize(image.width(), image.height());
    const soft = thumbnail(image, size.width, size.height);
    return soft ? { soft, palette: getBloomPalette(pixels) } : null;
  } catch {
    return null;
  }
}

/** Draw within the existing plate and its clipping/gesture ownership. Animation
 * runs on the UI thread only while the expanded player is visibly playing.
 * Only the premultiplied artwork tail is painted here; the native backing
 * shows through even when decoding or shader compilation fails. Its theme RGB
 * crosses the Canvas root explicitly for the pigment contrast calculation. */
export function MiniPlayerBloomMaterial({
  image,
  rect,
  cover,
  playing,
  surfaceRgb,
}: {
  image: SkImage;
  rect: DerivedValue<SkRRect>;
  cover: DerivedValue<SkRect>;
  playing: boolean;
  surfaceRgb: string;
}) {
  const effect = getEffect();
  const prepared = useMemo(() => prepareArtwork(image), [image]);
  const surface = useMemo(
    () => surfaceRgb.split(",").map((v) => Number(v.trim()) / 255),
    [surfaceRgb],
  );
  const time = useSharedValue(MINI_PLAYER_BLOOM_INITIAL_TIME);
  const initiallyReduced = useReducedMotion();
  const [reduced, setReduced] = useState(initiallyReduced);
  const [foreground, setForeground] = useState(
    AppState.currentState === "active",
  );
  useEffect(() => {
    const state = AppState.addEventListener("change", (value) =>
      setForeground(value === "active"),
    );
    const motion = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      setReduced,
    );
    return () => {
      state.remove();
      motion.remove();
    };
  }, []);
  const frame = useFrameCallback(({ timeSincePreviousFrame }) => {
    if (timeSincePreviousFrame !== null)
      time.value += Math.min(timeSincePreviousFrame, 50) / 1000;
  }, false);
  useEffect(() => {
    frame.setActive(
      Boolean(playing && foreground && !reduced && effect && prepared),
    );
    return () => frame.setActive(false);
  }, [frame, playing, foreground, reduced, effect, prepared]);
  const aspect = image.width() / image.height();
  const palette = prepared?.palette;
  const uniforms = useDerivedValue(() => ({
    uOrigin: [rect.value.rect.x, rect.value.rect.y],
    uSize: [rect.value.rect.width, rect.value.rect.height],
    uCover: [
      cover.value.x - rect.value.rect.x,
      cover.value.y - rect.value.rect.y,
      cover.value.width,
      cover.value.height,
    ],
    uArtworkScale: [aspect > 1 ? 1 / aspect : 1, aspect < 1 ? aspect : 1],
    uColor: palette?.color ?? surface,
    uSurfaceColor: surface,
    uTime: time.value,
    uStrength: MINI_PLAYER_BLOOM_STRENGTH,
    uImageSize: [image.width(), image.height()],
    uSoftImageSize: [prepared?.soft.width() ?? 1, prepared?.soft.height() ?? 1],
  }));
  if (!effect || !prepared) return null;
  return (
    <RoundedRect rect={rect}>
      <Shader source={effect} uniforms={uniforms}>
        <ImageShader image={image} tx="clamp" ty="clamp" />
        <ImageShader image={prepared.soft} tx="clamp" ty="clamp" />
      </Shader>
    </RoundedRect>
  );
}

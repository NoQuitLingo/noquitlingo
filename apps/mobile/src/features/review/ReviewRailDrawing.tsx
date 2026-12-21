/** @jsxImportSource react */
import { memo, useMemo } from "react";
import { Platform, StyleSheet, type ScaledSize } from "react-native";
import {
  Atlas,
  Canvas,
  FilterMode,
  MipmapMode,
  Skia,
  matchFont,
  useRSXformBuffer,
} from "@shopify/react-native-skia";
import { useDerivedValue, type SharedValue } from "react-native-reanimated";

export const railLetters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ#".split("");
type Ink = { color: string; fontWeight: "500" | "600" | "800" };
type Palette = {
  available: Ink;
  unavailable: Ink & { opacity: number };
  selected: Ink;
};

// Rasterize three native font weights once. A scrub draws this small texture
// in one pass instead of submitting 27 separate animated Fabric text views.
export function useRailGlyphAtlas(
  palette: Palette,
  fontSize: number,
  { scale, fontScale }: Pick<ScaledSize, "scale" | "fontScale">,
  enabled: boolean,
) {
  return useMemo(() => {
    if (!enabled || Platform.OS === "web") return null;
    const resolution = scale * 1.5;
    const size = fontSize * fontScale * resolution;
    const cell = Math.ceil(size * 1.7);
    // Nine columns keep the texture compact even at large system font scales.
    const columns = 9;
    const rows = Math.ceil(railLetters.length / columns);
    const surface = Skia.Surface.Make(cell * columns, cell * rows * 3);
    if (!surface) return null;
    try {
      const canvas = surface.getCanvas();
      canvas.clear(Skia.Color("transparent"));
      const styles = [palette.unavailable, palette.available, palette.selected];
      const rects = styles.map((style, row) => {
        const font = matchFont({
          fontFamily: Platform.OS === "android" ? "sans-serif" : "System",
          fontSize: size,
          fontWeight: style.fontWeight,
        });
        const { ascent, descent } = font.getMetrics();
        const baseline = (cell - ascent - descent) / 2;
        const paint = Skia.Paint();
        paint.setAntiAlias(true);
        paint.setColor(Skia.Color(style.color));
        if (row === 0) paint.setAlphaf(palette.unavailable.opacity);
        return railLetters.map((letter, i) => {
          const box = font.measureText(letter);
          const x = cell * (i % columns);
          const y = cell * (row * rows + Math.floor(i / columns));
          canvas.drawText(
            letter,
            x + (cell - box.width) / 2 - box.x,
            y + baseline,
            paint,
            font,
          );
          return Skia.XYWHRect(x, y, cell, cell);
        });
      });
      surface.flush();
      return { image: surface.makeImageSnapshot(), rects, cell, resolution };
    } finally {
      surface.dispose();
    }
  }, [enabled, scale, fontScale, fontSize, palette]);
}

type Texture = NonNullable<ReturnType<typeof useRailGlyphAtlas>>;
export type RailLens = {
  height: SharedValue<number>;
  center: SharedValue<number>;
  strength: SharedValue<number>;
};
const gaps = [0, 0.006, 0.0095, 0.004, 0];
const sampling = { filter: FilterMode.Linear, mipmap: MipmapMode.None };

export const ReviewRailDrawing = memo(function ReviewRailDrawing({
  atlas,
  lens,
  available,
  painted,
  selected,
}: {
  atlas: Texture;
  lens: RailLens;
  available: string;
  painted?: SharedValue<string | null>;
  selected: SharedValue<string | null>;
}) {
  const { cell, resolution, rects } = atlas;
  const { center, strength, height } = lens;
  const sprites = useDerivedValue(() => {
    const current = painted?.get() ?? selected.get();
    return railLetters.map(
      (letter, index) =>
        rects[!available.includes(letter) ? 0 : letter === current ? 2 : 1][
          index
        ],
    );
  });
  const transforms = useRSXformBuffer(
    railLetters.length,
    (transform, index) => {
      "worklet";
      const h = height.get();
      const relative = index - center.get();
      const d = Math.abs(relative);
      const amount = strength.get();
      const grow = d < 1 ? 0.5 - 0.32 * d : Math.max(0, (2 - d) * 0.18);
      const i = Math.floor(d);
      const gap = d < 4 ? gaps[i] + (gaps[i + 1] - gaps[i]) * (d - i) : 0;
      // On a short landscape pane keep the ink inside each touch slot.
      // The texture has 1.7 em cells; the lens can still enlarge a selection.
      const slot = h / railLetters.length;
      const scale = (1 + grow * amount) * Math.min(1 / resolution, (1.7 * slot) / cell);
      const y =
        ((index + 0.5) * h) / railLetters.length +
        Math.sign(relative) * gap * Math.min(h, 544) * amount;
      transform.set(scale, 0, 18 - (cell * scale) / 2, y - (cell * scale) / 2);
    },
  );
  return (
    <Canvas
      style={StyleSheet.absoluteFill}
      pointerEvents="none"
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Atlas
        image={atlas.image}
        sprites={sprites}
        transforms={transforms}
        sampling={sampling}
      />
    </Canvas>
  );
});

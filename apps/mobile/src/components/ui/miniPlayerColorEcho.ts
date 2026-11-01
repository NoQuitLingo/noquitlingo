import { smoothUnit } from "./miniPlayerDockGeometry";

export const MINI_PLAYER_COLOR_ECHO_WIDTH = 66;

/** A little plate separation at rest, never a second shadow beside the dock. */
export function getMiniPlayerOverlayShadowOpacity(progress: number) {
  "worklet";
  return 1 - smoothUnit(progress / 0.2);
}

/** A tiny RGBA sample of the current artwork is enough for decoration. Group
 * nearby colors so compressed backgrounds beat scattered text/portrait pixels.
 * Blend into the opaque theme surface, never into the content underneath it. */
export function getMiniPlayerColorEcho(
  pixels: Uint8Array | null,
  surface: ArrayLike<number>,
  dark: boolean,
): Float32Array {
  const bins = new Map<number, { count: number; rgb: number[] }>();
  if (pixels) {
    for (let i = 0; i + 3 < pixels.length; i += 4) {
      if (pixels[i + 3] < 128) continue;
      const r = pixels[i];
      const g = pixels[i + 1];
      const b = pixels[i + 2];
      const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
      const bin = bins.get(key) ?? { count: 0, rgb: [0, 0, 0] };
      bin.count += 1;
      bin.rgb[0] += r;
      bin.rgb[1] += g;
      bin.rgb[2] += b;
      bins.set(key, bin);
    }
  }
  let dominant: { count: number; rgb: number[] } | undefined;
  for (const bin of bins.values()) {
    if (!dominant || bin.count > dominant.count) dominant = bin;
  }
  if (!dominant) {
    return new Float32Array([surface[0], surface[1], surface[2], 1]);
  }
  const { count, rgb: total } = dominant;
  const rgb = total.map((value) => value / count / 255);
  const chroma = Math.max(...rgb) - Math.min(...rgb);
  // Neutral covers get a whisper of shading rather than a gray frame; dark
  // themes need less tint so the cover does not acquire a luminous surround.
  const strength = dark ? 0.08 + 0.04 * chroma : 0.08 + 0.16 * chroma;
  return new Float32Array([
    surface[0] + (rgb[0] - surface[0]) * strength,
    surface[1] + (rgb[1] - surface[1]) * strength,
    surface[2] + (rgb[2] - surface[2]) * strength,
    1,
  ]);
}

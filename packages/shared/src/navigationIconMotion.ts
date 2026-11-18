/** Approved navigation icons: one geometry/timing source for Web and native SVG.
 * Helpers used by native animatedProps are worklets; no platform UI is imported.
 */
export type NavigationIconId =
  "home" | "library" | "podcast" | "review" | "stats" | "settings";

export interface NavigationIconPart {
  d: string;
  strokeWidth?: number;
  dashLength?: number;
  opacity?: number;
  filled?: boolean;
}

export interface NavigationIconFrame {
  d: string;
  opacity: number;
  strokeDashoffset: number;
  strokeWidth: number;
}

export const NAVIGATION_ICON_DURATION: Record<NavigationIconId, number> = {
  home: 320,
  library: 576,
  podcast: 520,
  review: 440,
  stats: 720,
  settings: 420,
};

const GEAR_POINTS: [number, number][] = [];
for (let tooth = 0; tooth < 6; tooth += 1) {
  for (const [offset, radius] of [
    [-30, 7.1],
    [-17, 7.1],
    [-11, 9.5],
    [11, 9.5],
    [17, 7.1],
    [30, 7.1],
  ]) {
    const angle = ((tooth * 60 + offset - 90) * Math.PI) / 180;
    GEAR_POINTS.push([Math.cos(angle) * radius, Math.sin(angle) * radius]);
  }
}

function gearPath(degrees: number): string {
  "worklet";
  const angle = (degrees * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  let path = "";
  for (let index = 0; index < GEAR_POINTS.length; index += 1) {
    const [x, y] = GEAR_POINTS[index];
    const rotatedX = Math.round((12 + x * cos - y * sin) * 1000) / 1000;
    const rotatedY = Math.round((12 + x * sin + y * cos) * 1000) / 1000;
    path += `${index === 0 ? "M" : "L"}${rotatedX} ${rotatedY}`;
  }
  return `${path}Z`;
}

function circlePath(radius: number): string {
  "worklet";
  return `M${12 - radius} 12a${radius} ${radius} 0 1 0 ${radius * 2} 0a${radius} ${radius} 0 1 0 ${-radius * 2} 0`;
}

function radioWavesPath(radius: number, scale: number): string {
  "worklet";
  const diagonal = (radius === 6 ? 4.24 : 7.07) * scale;
  const r = radius * scale;
  return `M${12 - diagonal} ${12 - diagonal}a${r} ${r} 0 0 0 0 ${diagonal * 2}M${12 + diagonal} ${12 - diagonal}a${r} ${r} 0 0 1 0 ${diagonal * 2}`;
}

export const NAVIGATION_ICON_PARTS: Record<
  NavigationIconId,
  readonly NavigationIconPart[]
> = {
  home: [
    { d: "M21 10v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V10" },
    { d: "M3 10L12 3L21 10", dashLength: 2 * Math.sqrt(130) },
    { d: "M9 21V13H15V21", dashLength: 22 },
  ],
  library: [
    { d: "M12 7C9 4 6 4 2 4v15c4 0 7 0 10 3" },
    { d: "M12 7c3-3 6-3 10-3v15c-4 0-7 0-10 3" },
    { d: "M12 7v15" },
    { d: "M5 10h4M5 13h3", dashLength: 7, strokeWidth: 1.4, opacity: 0 },
    { d: "M15 10h4M15 13h3", dashLength: 7, strokeWidth: 1.4, opacity: 0 },
  ],
  podcast: [
    { d: radioWavesPath(10, 1) },
    { d: radioWavesPath(6, 1) },
    { d: circlePath(2), filled: true, opacity: 0.09 },
    { d: circlePath(2) },
  ],
  review: [
    { d: "M13 6h8M13 16h8" },
    { d: "m3 6 2 2 4-4", dashLength: 6 * Math.SQRT2 },
    { d: "m3 16 2 2 4-4", dashLength: 6 * Math.SQRT2 },
  ],
  stats: [{ d: "M6 20V14" }, { d: "M12 20V4" }, { d: "M18 20V10" }],
  settings: [
    { d: gearPath(0) },
    { d: circlePath(3), filled: true, opacity: 0.09 },
    { d: circlePath(3) },
  ],
};

function clamp(value: number): number {
  "worklet";
  return Math.min(1, Math.max(0, value));
}

function mix(from: number, to: number, progress: number): number {
  "worklet";
  return from + (to - from) * progress;
}

/** Solve the CSS timing curve so both renderers use the prototype's easing. */
function bezier(
  progress: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  "worklet";
  if (progress <= 0 || progress >= 1) return clamp(progress);
  let low = 0;
  let high = 1;
  let t = progress;
  for (let step = 0; step < 14; step += 1) {
    const inverse = 1 - t;
    const x =
      3 * inverse * inverse * t * x1 + 3 * inverse * t * t * x2 + t * t * t;
    if (x < progress) low = t;
    else high = t;
    t = (low + high) / 2;
  }
  const inverse = 1 - t;
  return 3 * inverse * inverse * t * y1 + 3 * inverse * t * t * y2 + t * t * t;
}

function peakValue(
  progress: number,
  from: number,
  peak: number,
  to: number,
  offset: number,
): number {
  "worklet";
  return progress < offset
    ? mix(from, peak, progress / offset)
    : mix(peak, to, (progress - offset) / (1 - offset));
}

/** A time at/after duration is always the literal resting icon, including marks
 * hidden at rest. Only SVG paint changes; the nav layout stays fixed.
 */
export function getNavigationIconFrame(
  icon: NavigationIconId,
  partIndex: number,
  elapsedMs: number,
): NavigationIconFrame {
  "worklet";
  const part = NAVIGATION_ICON_PARTS[icon][partIndex];
  const resting = {
    d: part.d,
    opacity: part.opacity ?? 1,
    strokeDashoffset: 0,
    strokeWidth: part.strokeWidth ?? 1.8,
  };
  if (elapsedMs < 0 || elapsedMs >= NAVIGATION_ICON_DURATION[icon]) {
    return resting;
  }

  if (icon === "home" && partIndex > 0) {
    const isRoof = partIndex === 1;
    const progress = bezier(
      clamp((elapsedMs - (isRoof ? 0 : 120)) / (isRoof ? 240 : 200)),
      0.3,
      0,
      0.2,
      1,
    );
    return {
      ...resting,
      opacity: mix(0.4, 1, progress),
      strokeDashoffset: (part.dashLength ?? 0) * (1 - progress),
    };
  }

  if (icon === "library" && partIndex >= 3) {
    // G: left page first, then right; preserve the tuned draw / hold / fade.
    const pageMs = elapsedMs - (partIndex === 4 ? 69.12 : 0);
    const drawMs = 92.16;
    const holdMs = 276.48;
    const fadeMs = 138.24;
    const draw = bezier(clamp(pageMs / drawMs), 0, 0, 0.58, 1);
    const fade = bezier(
      clamp((pageMs - drawMs - holdMs) / fadeMs),
      0.42,
      0,
      0.58,
      1,
    );
    return {
      ...resting,
      opacity: pageMs < drawMs ? draw : 1 - fade,
      strokeDashoffset: (part.dashLength ?? 0) * (1 - draw),
    };
  }

  if (icon === "stats") {
    // B: only the tops move. Each bottom remains exactly (x, 20).
    const height = [6, 16, 10][partIndex];
    const localMs = Math.max(0, elapsedMs - partIndex * 120);
    const rising = localMs < 300;
    const phase = clamp(rising ? localMs / 300 : (localMs - 300) / 180);
    const sine = (1 - Math.cos(Math.PI * phase)) / 2;
    const scale = rising ? mix(0.55, 1.08, sine) : mix(1.08, 1, sine);
    return {
      ...resting,
      d: `M${6 + partIndex * 6} 20V${20 - height * scale}`,
    };
  }

  if (icon === "review" && partIndex > 0) {
    const progress = bezier(
      clamp((elapsedMs - (partIndex - 1) * 120) / 320),
      0.3,
      0,
      0.2,
      1,
    );
    return {
      ...resting,
      opacity: mix(0.35, 1, progress),
      strokeDashoffset: (part.dashLength ?? 0) * (1 - progress),
    };
  }

  if (icon === "podcast") {
    if (partIndex >= 2) {
      const progress = bezier(clamp(elapsedMs / 300), 0.22, 1, 0.36, 1);
      const scale = peakValue(progress, 0.85, 1.16, 1, 0.4);
      return {
        ...resting,
        d: circlePath(2 * scale),
        strokeWidth: resting.strokeWidth * scale,
      };
    }
    const outer = partIndex === 0;
    const progress = bezier(
      clamp((elapsedMs - (outer ? 120 : 40)) / (outer ? 400 : 380)),
      0.22,
      1,
      0.36,
      1,
    );
    const offset = outer ? 0.65 : 0.6;
    const scale = peakValue(
      progress,
      outer ? 0.9 : 0.91,
      outer ? 1.015 : 1.02,
      1,
      offset,
    );
    return {
      ...resting,
      d: radioWavesPath(outer ? 10 : 6, scale),
      opacity: peakValue(progress, outer ? 0.2 : 0.25, 1, 1, offset),
      strokeWidth: resting.strokeWidth * scale,
    };
  }

  if (icon === "settings" && partIndex === 0) {
    const progress = bezier(clamp(elapsedMs / 420), 0.25, 0.1, 0.25, 1);
    // Sixfold symmetry makes the forward 60-degree step reset invisibly.
    return { ...resting, d: gearPath(60 * progress) };
  }

  return resting;
}

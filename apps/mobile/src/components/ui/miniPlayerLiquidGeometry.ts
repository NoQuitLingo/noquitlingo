import {
  clampUnit,
  MINI_PLAYER_RIPPLE_DURATION,
  smoothUnit,
  type MiniPlayerDockPose,
} from "./miniPlayerDockGeometry";

export const MINI_PLAYER_EDGE_PADDING = 128;
export type MiniPlayerLiquidPose = MiniPlayerDockPose & {
  halfWidth: number;
  halfHeight: number;
  radiusX: number;
  radiusY: number;
};

export function getMiniPlayerLiquidCover(pose: MiniPlayerLiquidPose) {
  "worklet";
  const { x, y, halfWidth, halfHeight, radiusX: rx, radiusY: ry } = pose;
  const left = x - halfWidth;
  const right = x + halfWidth;
  const top = y - halfHeight;
  const bottom = y + halfHeight;
  return `M ${left + rx} ${top} H ${right - rx}
    A ${rx} ${ry} 0 0 1 ${right} ${top + ry} V ${bottom - ry}
    A ${rx} ${ry} 0 0 1 ${right - rx} ${bottom} H ${left + rx}
    A ${rx} ${ry} 0 0 1 ${left} ${bottom - ry} V ${top + ry}
    A ${rx} ${ry} 0 0 1 ${left + rx} ${top} Z`;
}

/** Approved HTML H geometry: broad wet contact at the wall, a concave neck,
 * and tangents that meet the actual rounded artwork rather than its bounding box. */
export function getMiniPlayerLiquidConnection(pose: MiniPlayerLiquidPose) {
  "worklet";
  const { x, y, width, halfWidth, halfHeight, radiusX: rx, radiusY: ry } = pose;
  const gap = width - (x + halfWidth);
  if (!pose.atScreenEdge || gap >= 14) return null;
  const merge = smoothUnit((14 - gap) / 18);
  const edge = width + 0.02;
  const right = x + halfWidth;
  const anchor = Math.min(width - 14, right - 2);
  const span = edge - anchor;
  const top = y - halfHeight;
  const bottom = y + halfHeight;
  const upperLift = 7.2 * merge;
  const lowerLift = 6.6 * merge;
  const pinch = smoothUnit(Math.max(0, gap) / 14);
  const open = smoothUnit(Math.max(0, gap) / 4);
  const neckX =
    (anchor + span * 0.55) * (1 - open) + (right + edge) * 0.5 * open;
  const corner = clampUnit((anchor - (right - rx)) / rx);
  const arc = Math.sqrt(1 - corner * corner);
  const inset = ry * (1 - arc);
  const slope = ((ry / rx) * corner) / Math.max(0.01, arc);
  const startTop = top + inset;
  const startBottom = bottom - inset;
  const neckTop =
    y - ((halfHeight + upperLift * 0.22) * (1 - pinch) + 1.1 * pinch);
  const neckBottom =
    y + ((halfHeight + lowerLift * 0.22) * (1 - pinch) + 1.1 * pinch);
  const wallHalf = halfHeight * (1 - 0.12 * pinch);
  const wallTop = y - wallHalf - upperLift;
  const wallBottom = y + wallHalf + lowerLift;
  const shoulderHandle = Math.min(2, (neckX - anchor) * 0.18);
  const neckHandle = (neckX - anchor) * 0.38;
  const wallHandle = (edge - neckX) * 0.45;
  const topTangent = ((wallTop - startTop) / span) * 0.65 * (1 - open);
  const bottomTangent = ((wallBottom - startBottom) / span) * 0.65 * (1 - open);
  const path = `M ${anchor} ${startTop}
    C ${anchor + shoulderHandle} ${startTop + slope * shoulderHandle} ${neckX - neckHandle} ${neckTop - topTangent * neckHandle} ${neckX} ${neckTop}
    C ${neckX + wallHandle} ${neckTop + topTangent * wallHandle} ${edge} ${wallTop + (neckTop - wallTop) * 0.45} ${edge} ${wallTop}
    L ${edge} ${wallBottom}
    C ${edge} ${wallBottom - (wallBottom - neckBottom) * 0.45} ${neckX + wallHandle} ${neckBottom + bottomTangent * wallHandle} ${neckX} ${neckBottom}
    C ${neckX - neckHandle} ${neckBottom - bottomTangent * neckHandle} ${anchor + shoulderHandle} ${startBottom - slope * shoulderHandle} ${anchor} ${startBottom} Z`;
  // Same winding direction: nonzero filling gives one silhouette without a
  // path-union operation or an interior shadow along the original cover edge.
  return {
    path,
    merge,
    silhouette: `${getMiniPlayerLiquidCover(pose)} ${path}`,
  };
}

export type MiniPlayerLiquidConnection = ReturnType<
  typeof getMiniPlayerLiquidConnection
>;

/** One opaque displacement of the physical edge; no colored rings or fading
 * gray underlay. Its finite envelope broadens and settles without oscillation. */
export function getMiniPlayerEdgeRipple(
  pose: MiniPlayerLiquidPose,
  ageMillis: number,
  impact: number,
) {
  "worklet";
  if (
    !pose.atScreenEdge ||
    ageMillis < 0 ||
    ageMillis >= MINI_PLAYER_RIPPLE_DURATION
  )
    return "";
  const t = ageMillis / 1000;
  const phase = t / 0.105;
  const swell = phase * Math.exp(1 - phase);
  // Broader along the edge and deeper into the screen, without enlarging the
  // artwork or introducing another translucent layer beneath it.
  const amplitude = (3.4 + 5.4 * impact) * swell;
  const spread = 48 + 68 * (1 - Math.exp(-t * 3));
  const start = Math.max(-MINI_PLAYER_EDGE_PADDING, pose.y - spread * 2.7);
  const end = Math.min(
    pose.height + MINI_PLAYER_EDGE_PADDING,
    pose.y + spread * 2.9,
  );
  const points = [];
  for (let i = 0; i <= 48; i += 1) {
    const y = start + ((end - start) * i) / 48;
    const dy = y - pose.y;
    const u = dy / (spread * (1 + 0.08 * Math.tanh(dy / 20)));
    points.push({ x: pose.width + 0.2 - amplitude * Math.exp(-u * u), y });
  }
  const point = (p: { x: number; y: number }) =>
    `${p.x.toFixed(2)} ${p.y.toFixed(2)}`;
  let path = `M ${point(points[0])}`;
  for (let i = 1; i < points.length; i += 1) {
    const p = points[i];
    const next = points[i + 1] ?? p;
    path += ` Q ${point(p)} ${point({ x: (p.x + next.x) / 2, y: (p.y + next.y) / 2 })}`;
  }
  return `${path} L ${pose.width + 6} ${end} L ${pose.width + 6} ${start} Z`;
}

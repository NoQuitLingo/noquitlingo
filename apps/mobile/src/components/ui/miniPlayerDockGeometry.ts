export const MINI_PLAYER_HEIGHT = 58;
export const MINI_PLAYER_GUTTER = 12;
const DOCKED_HIT_WIDTH = 68;
export const MINI_PLAYER_EDGE_COVER_SIZE = 56;
const EXPANDED_EDGE_COVER_INSET = 0;
export const MINI_PLAYER_EXPANDED_EDGE_ARTWORK_RADIUS_RATIO =
  (15 - EXPANDED_EDGE_COVER_INSET) /
  (MINI_PLAYER_EDGE_COVER_SIZE - EXPANDED_EDGE_COVER_INSET * 2);
const DOCKED_VISIBLE_FRACTION = 0.85;
// The joined cover and bar rebound together within the outer screen gutter.
const EXPANDED_REBOUND_LIMIT = 4;
export const MINI_PLAYER_FOLDED_ARTWORK_RADIUS_RATIO = 12 / 64;
export const MINI_PLAYER_DOCKED_ARTWORK_RADIUS_RATIO = 11.25 / 44;
export const MINI_PLAYER_RIPPLE_DURATION = 820;

export function clampUnit(value: number) {
  "worklet";
  return Math.max(0, Math.min(1, value));
}

export function smoothUnit(value: number) {
  "worklet";
  const p = clampUnit(value);
  return p * p * (3 - 2 * p);
}

/** Coordinates are relative to the full-width gesture host, not its glass plate.
 * A lateral safe-area inset retains the floating tile rather than docking under
 * a landscape cutout. The actual image stays mounted in either presentation. */
export function getMiniPlayerDockPose(
  width: number,
  height: number,
  progress: number,
  leftInset = 0,
  rightInset = 0,
  maxWidth = Infinity,
  physicalRightEdge = rightInset === 0,
) {
  "worklet";
  const p = clampUnit(progress);
  // Centre a bounded plate, but always dock against the actual safe edge.
  // Derive both from the same measured host, including during a resize.
  const available = width - leftInset - rightInset - 2 * MINI_PLAYER_GUTTER;
  const extraGutter = Math.max(0, (available - maxWidth) / 2);
  const leftGutter = MINI_PLAYER_GUTTER + leftInset + extraGutter;
  const rightGutter = MINI_PLAYER_GUTTER + rightInset + extraGutter;
  const expandedWidth = Math.max(
    MINI_PLAYER_HEIGHT,
    width - leftGutter - rightGutter,
  );
  const atScreenEdge =
    physicalRightEdge && extraGutter === 0 && expandedWidth > DOCKED_HIT_WIDTH;
  const foldedWidth = atScreenEdge ? DOCKED_HIT_WIDTH : MINI_PLAYER_HEIGHT;
  const surfaceWidth = expandedWidth + (foldedWidth - expandedWidth) * p;
  const gutterTravel = atScreenEdge ? rightGutter : extraGutter;
  const marginRight = rightGutter - gutterTravel * p;
  // Most of the larger cover sits inward of Android's system-Back zone. The
  // physical edge still belongs to the OS; the whole 68pt target stays onscreen.
  const foldedCenter = atScreenEdge
    ? foldedWidth -
      MINI_PLAYER_EDGE_COVER_SIZE * (DOCKED_VISIBLE_FRACTION - 0.5)
    : 27;
  const travel = Math.max(
    0,
    expandedWidth -
      foldedWidth +
      gutterTravel +
      foldedCenter -
      29,
  );
  // Keep size and layout progress clamped while allowing a small leftward
  // excursion. The cover and its bar retain their alignment through rebound.
  const excess = Math.min(0, progress) * travel;
  const rebound = excess / (1 + Math.abs(excess) / EXPANDED_REBOUND_LIMIT);
  const surfaceOffsetX = rebound;
  const surfaceLeft = width - marginRight - surfaceWidth + surfaceOffsetX;
  const translateX = (foldedCenter - 29) * p;
  const translateY = atScreenEdge ? 0 : -2 * p;
  const expandedSize =
    MINI_PLAYER_EDGE_COVER_SIZE - EXPANDED_EDGE_COVER_INSET * 2;
  const foldedSize = atScreenEdge ? MINI_PLAYER_EDGE_COVER_SIZE : 44;
  const size = expandedSize + (foldedSize - expandedSize) * p;
  const expandedRadius =
    expandedSize * MINI_PLAYER_EXPANDED_EDGE_ARTWORK_RADIUS_RATIO;
  const radiusRatio = atScreenEdge
    ? MINI_PLAYER_DOCKED_ARTWORK_RADIUS_RATIO
    : MINI_PLAYER_FOLDED_ARTWORK_RADIUS_RATIO;
  const radius =
    (expandedRadius + (expandedSize * radiusRatio - expandedRadius) * p) *
    (size / expandedSize);
  return {
    progress: p,
    atScreenEdge,
    travel,
    expandedX: leftGutter + 29,
    expandedLeft: leftGutter,
    expandedWidth,
    surfaceWidth,
    surfaceLeft,
    surfaceOffsetX,
    marginRight,
    translateX,
    translateY,
    x: surfaceLeft + 29 + translateX,
    y: height / 2 + translateY,
    size,
    radius,
    width,
    height,
  };
}

export type MiniPlayerDockPose = ReturnType<typeof getMiniPlayerDockPose>;

/** Keep the native row's right edge fixed while its full-size contents and
 * glass follow the cover. Their spatial order supplies the reveal sequence. */
export function getMiniPlayerChromeMotion(pose: MiniPlayerDockPose) {
  "worklet";
  if (!pose.atScreenEdge) {
    return { viewportOffsetX: 0, contentOffsetX: 0 };
  }
  return {
    viewportOffsetX: pose.expandedLeft + pose.surfaceOffsetX - pose.surfaceLeft,
    contentOffsetX: Math.max(0, pose.x - pose.expandedX - pose.surfaceOffsetX),
  };
}

/** Edge controls slide through a rounded viewport at full opacity. Fading an
 * elevated Android button exposes its shadow outline before it disappears. */
export function getMiniPlayerChromeOpacity(pose: MiniPlayerDockPose) {
  "worklet";
  if (pose.atScreenEdge) return { backing: 1, details: 1 };
  return {
    backing: clampUnit((0.18 - pose.progress) / 0.1),
    details: clampUnit(1 - pose.progress / 0.08),
  };
}

/** Keep the plate lifted while it is exposed. Hand its shadow to the cover only
 * when the clipped plate has shrunk to the cover's width near the screen edge. */
export function getMiniPlayerOverlayShadowOpacity(pose: MiniPlayerDockPose) {
  "worklet";
  const visibleWidth =
    pose.expandedWidth - 2 - getMiniPlayerChromeMotion(pose).contentOffsetX;
  return smoothUnit((visibleWidth - pose.size) / pose.size);
}

/** A deliberate pull expands; a short tug returns to its previous destination.
 * Project a little of the release momentum so a light moving pull can clear the
 * threshold without requiring the same distance as a stopped drag. */
export function getMiniPlayerReleaseTarget(
  previous: number,
  translation: number,
  velocity: number,
  distance: number,
) {
  "worklet";
  if (Math.abs(translation) > 8 && Math.abs(velocity) > 380) {
    return velocity > 0 ? 1 : 0;
  }
  // Ignore noisy velocity on a tap or a barely displaced pointer.
  const projected =
    translation + (Math.abs(translation) > 8 ? velocity * 0.12 : 0);
  if (previous === 1 && projected < -Math.min(42, distance * 0.25)) return 0;
  if (previous === 0 && projected > Math.min(46, distance * 0.25)) return 1;
  return previous;
}

/** Gesture velocity is pt/s; the spring animates unit progress. A fast release
 * gets less friction and less endpoint pull, letting its own velocity carry the
 * cover. Slow drags retain a firmer, gently damped snap instead of drifting. */
export function getMiniPlayerReleaseSpring(velocity: number, distance: number) {
  "worklet";
  const speed = Math.max(-3600, Math.min(3600, velocity));
  const momentum = clampUnit(Math.abs(speed) / 1800);
  return {
    velocity: speed / Math.max(1, distance),
    damping: 24 - 12 * momentum,
    stiffness: 180 - 80 * momentum,
  };
}

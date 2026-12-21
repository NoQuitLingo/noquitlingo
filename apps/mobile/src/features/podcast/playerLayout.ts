import { radiusTokens, spacingTokens } from "../../styles/tokens";

export const PODCAST_PLAYER_INSET = spacingTokens.xl;
export const AUDIOBOOK_COVER_ASPECT_RATIO = 2 / 3;
export const PODCAST_FULL_COVER_RADIUS = 14;
export const PODCAST_FULL_COVER_MAX_SIZE = 400;
export const PODCAST_ACTION_MIN_WIDTH = 92;
export const PODCAST_ACTION_TARGET = 44;

// Paint the outline inside the 44pt target, even when a control has multiple buttons.
const actionHeight = 38;
export const PODCAST_ACTION_OUTLINE = {
  position: "absolute",
  left: 0,
  right: 0,
  top: (PODCAST_ACTION_TARGET - actionHeight) / 2,
  height: actionHeight,
  borderRadius: actionHeight / 2,
  borderWidth: 1,
} as const;

export const PODCAST_PLAYER_ARTWORK_FRAME_RADIUS = radiusTokens["2xl"];
export const PODCAST_PLAYER_ARTWORK_BORDER_WIDTH = 1;
// Shared flights measure the image face inside the full player's border.
export const PODCAST_PLAYER_ARTWORK_FACE_RADIUS =
  PODCAST_PLAYER_ARTWORK_FRAME_RADIUS - PODCAST_PLAYER_ARTWORK_BORDER_WIDTH;

type PodcastPlayerViewport = {
  width: number;
  height: number;
};

/** Use the registered artwork shape at both ends of a shared-cover flight. */
export function getPodcastCoverCornerRadius(
  bounds: PodcastPlayerViewport,
  shape: {
    circular: boolean;
    cornerRadiusRatio?: number;
    cornerRadius?: number;
  },
  size: "mini" | "full",
): number {
  "worklet";
  const side = Math.min(bounds.width, bounds.height);
  if (shape.cornerRadiusRatio !== undefined)
    return side * shape.cornerRadiusRatio;
  if (shape.circular) return side / 2;
  return (
    shape.cornerRadius ??
    (size === "full" ? PODCAST_PLAYER_ARTWORK_FACE_RADIUS : 6)
  );
}

const PLAYER_HORIZONTAL_PADDING = 64;
const MAX_ARTWORK_SIZE = 320;
const ARTWORK_VIEWPORT_HEIGHT_RATIO = 0.38;

export function getPodcastPlayerArtworkSize(
  viewport: PodcastPlayerViewport,
  fullWidth = false,
): number {
  // Full players measure the space left above the footer. The longest side
  // fits the same stage for square episodes and portrait book covers.
  if (fullWidth) {
    return Math.max(
      0,
      Math.min(
        PODCAST_FULL_COVER_MAX_SIZE,
        viewport.width - 2 * PODCAST_PLAYER_INSET,
      ),
    );
  }
  return Math.max(
    0,
    Math.round(
      Math.min(
        MAX_ARTWORK_SIZE,
        viewport.width - PLAYER_HORIZONTAL_PADDING,
        viewport.height * ARTWORK_VIEWPORT_HEIGHT_RATIO,
      ),
    ),
  );
}

import { radiusTokens } from "../../styles/tokens";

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
  shape: { circular: boolean; cornerRadiusRatio?: number },
  size: "mini" | "full",
): number {
  "worklet";
  const side = Math.min(bounds.width, bounds.height);
  if (shape.cornerRadiusRatio !== undefined)
    return side * shape.cornerRadiusRatio;
  if (shape.circular) return side / 2;
  return size === "full" ? PODCAST_PLAYER_ARTWORK_FACE_RADIUS : 6;
}

const PLAYER_HORIZONTAL_PADDING = 64;
const MAX_ARTWORK_SIZE = 320;
const ARTWORK_VIEWPORT_HEIGHT_RATIO = 0.38;

export function getPodcastPlayerArtworkSize(
  viewport: PodcastPlayerViewport,
): number {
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

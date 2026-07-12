type PodcastPlayerViewport = {
  width: number;
  height: number;
};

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

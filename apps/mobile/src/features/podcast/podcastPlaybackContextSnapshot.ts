import type { PodcastPlaybackContext } from "@lumoralingo/api";

let snapshot: PodcastPlaybackContext = { mode: "single" };

function cloneContext(context: PodcastPlaybackContext): PodcastPlaybackContext {
  if (context.mode === "single") return { ...context };
  return {
    ...context,
    queue: context.queue ? [...context.queue] : undefined,
  };
}

export function publishPodcastPlaybackContextSnapshot(
  context: PodcastPlaybackContext,
): void {
  snapshot = cloneContext(context);
}

export function getPodcastPlaybackContextSnapshot(): PodcastPlaybackContext {
  return cloneContext(snapshot);
}

export function resetPodcastPlaybackContextSnapshot(): void {
  snapshot = { mode: "single" };
}

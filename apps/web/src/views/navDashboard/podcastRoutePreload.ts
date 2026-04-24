type PodcastRouteLoader = () => Promise<unknown>;

let podcastRoutePreloadPromise: Promise<unknown> | null = null;

const defaultPodcastRouteLoader = () => import("../podcast/PodcastLibraryView");

export function preloadPodcastRoute(
  loader: PodcastRouteLoader = defaultPodcastRouteLoader,
): Promise<unknown> {
  if (!podcastRoutePreloadPromise) {
    podcastRoutePreloadPromise = loader().catch((error) => {
      podcastRoutePreloadPromise = null;
      throw error;
    });
  }
  return podcastRoutePreloadPromise;
}

export function resetPodcastRoutePreloadForTest() {
  podcastRoutePreloadPromise = null;
}

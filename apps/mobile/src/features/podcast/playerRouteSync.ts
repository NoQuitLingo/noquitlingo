export type PodcastPlayerRouteSyncAction =
  | "replace-route-with-current"
  | "refresh-current-metadata"
  | "start-route-episode"
  | "leave-dismissed-route"
  | "wait";

type ResolvePodcastPlayerRouteSyncActionOptions = {
  currentEpisodeId?: number | null;
  displayEpisodeId?: number | null;
  hasInitializedRoute: boolean;
  routeChanged: boolean;
  routeEpisodeId: number;
};

export function resolvePodcastPlayerRouteSyncAction({
  currentEpisodeId,
  displayEpisodeId,
  hasInitializedRoute,
  routeChanged,
  routeEpisodeId,
}: ResolvePodcastPlayerRouteSyncActionOptions): PodcastPlayerRouteSyncAction {
  if (!displayEpisodeId) {
    return "wait";
  }

  if (!currentEpisodeId) {
    // Closing the mini-player retires playback, while navigation can retain
    // this initialized screen underneath another route.
    return hasInitializedRoute && !routeChanged
      ? "leave-dismissed-route"
      : "start-route-episode";
  }

  if (currentEpisodeId === displayEpisodeId) {
    return "refresh-current-metadata";
  }

  if (
    hasInitializedRoute &&
    !routeChanged &&
    currentEpisodeId !== routeEpisodeId
  ) {
    return "replace-route-with-current";
  }

  return "start-route-episode";
}

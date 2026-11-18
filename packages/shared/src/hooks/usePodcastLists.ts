import { useMemo } from "react";
import { getLocalDataRuntime } from "../localData/runtime";
import { LocalDataError } from "../localData/contracts";
import {
  podcastFavoriteIdsLocalResource,
  podcastFavoritesLocalResource,
  podcastPlaylistsLocalResource,
} from "../localData/features/podcastLists";
import { useLocalDataResource } from "./useLocalDataResource";

function requiredRuntime() {
  const runtime = getLocalDataRuntime();
  if (!runtime) throw new LocalDataError("storage-unavailable");
  return runtime;
}
export function usePodcastFavoriteIdsReadModel(enabled = true) {
  const resource = useMemo(podcastFavoriteIdsLocalResource, []);
  return useLocalDataResource({
    runtime: requiredRuntime(),
    resource,
    enabled,
  });
}
export function usePodcastFavoritesReadModel(
  limit = 200,
  offset = 0,
  enabled = true,
  synchronize = true,
) {
  const resource = useMemo(
    () => podcastFavoritesLocalResource(limit, offset),
    [limit, offset],
  );
  return useLocalDataResource({
    runtime: requiredRuntime(),
    resource,
    enabled,
    synchronize,
  });
}
export function usePodcastPlaylistsReadModel(synchronize = true) {
  const resource = useMemo(podcastPlaylistsLocalResource, []);
  return useLocalDataResource({
    runtime: requiredRuntime(),
    resource,
    synchronize,
  });
}

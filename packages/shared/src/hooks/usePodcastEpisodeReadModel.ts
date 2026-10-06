import { useMemo } from "react";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import { getLocalDataRuntime } from "../localData/runtime";
import { podcastEpisodeLocalResource } from "../localData/features/podcast";
import { useLocalDataResource } from "./useLocalDataResource";

export function usePodcastEpisodeReadModel(
  cache: ClientReadCache,
  episodeId: number,
  options: { enabled?: boolean; observeOnly?: boolean } = {},
) {
  const runtime = getLocalDataRuntime(cache);
  if (!runtime) throw new Error("Local data unavailable");
  const resource = useMemo(() => {
    const value = podcastEpisodeLocalResource(episodeId);
    return options.observeOnly
      ? { ...value, synchronize: async () => {} }
      : value;
  }, [episodeId, options.observeOnly]);
  return useLocalDataResource({ runtime, resource, enabled: options.enabled });
}

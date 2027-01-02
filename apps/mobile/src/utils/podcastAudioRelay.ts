import { ensurePodcastAudioRelayAllowed } from "@noquitlingo/shared/client-policy";
import { requirePodcastPlaybackRelay } from "@noquitlingo/shared/local-data";
import { useSettingsStore } from "@noquitlingo/store";

export function resolveMobilePodcastPlaybackRelay(isCurrent: () => boolean) {
  const optedIn = () => useSettingsStore.getState().podcastProxyPlaybackEnabled;
  return requirePodcastPlaybackRelay(
    optedIn(),
    async () =>
      isCurrent() &&
      (await ensurePodcastAudioRelayAllowed()) &&
      isCurrent() &&
      optedIn(),
  );
}

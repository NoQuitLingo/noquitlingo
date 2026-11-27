import { ensurePodcastAudioRelayAllowed } from "@lumoralingo/shared/client-policy";
import { useSettingsStore } from "@lumoralingo/store";

export async function canUsePodcastAudioRelay(isCurrent: () => boolean) {
  const optedIn = () =>
    isCurrent() && useSettingsStore.getState().podcastProxyPlaybackEnabled;

  return optedIn() && (await ensurePodcastAudioRelayAllowed()) && optedIn();
}

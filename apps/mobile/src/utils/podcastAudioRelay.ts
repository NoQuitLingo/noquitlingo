import { ensurePodcastAudioRelayAllowed } from "@noquitlingo/shared/client-policy";
import { useSettingsStore } from "@noquitlingo/store";

export async function canUsePodcastAudioRelay(isCurrent: () => boolean) {
  const optedIn = () =>
    isCurrent() && useSettingsStore.getState().podcastProxyPlaybackEnabled;

  return optedIn() && (await ensurePodcastAudioRelayAllowed()) && optedIn();
}

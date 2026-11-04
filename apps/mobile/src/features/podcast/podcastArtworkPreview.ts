import { authService } from "@lumoralingo/api";
import { createMediaDescriptor } from "@lumoralingo/shared/client-cache";
import { getMobileMediaCache } from "../../lib/mobileClientCache";
import { resolvePodcastArtworkDescriptor } from "./podcastArtworkMetadata";

type Admission = ReturnType<
  ReturnType<typeof getMobileMediaCache>["getAdmission"]
>;
export type PodcastArtworkPreview = {
  token: string;
  episodeId: number;
  uri: string;
  admission: Admission;
};

// One navigation hint, not another image cache. Never store file/data URIs or
// bytes here. The destination acquires its own lease from the existing cache.
let selected: PodcastArtworkPreview | undefined;
let sequence = 0;

export function preparePodcastArtworkPreview(
  episodeId: number,
  displayedUri: string | undefined,
): string | undefined {
  selected = undefined;
  if (!displayedUri) return;
  const cache = getMobileMediaCache();
  const admission = cache.getAdmission();
  if (!admission.scope) return;
  const descriptor = createMediaDescriptor(
    displayedUri,
    authService.getBaseUrl(),
  );
  if (!descriptor || !cache.warm.peek(descriptor)?.result.file) return;
  selected = {
    token: String(++sequence),
    episodeId,
    uri: displayedUri,
    admission,
  };
  return selected.token;
}

export function getPodcastArtworkPreview(
  episodeId: number,
  token: string | undefined,
): PodcastArtworkPreview | undefined {
  if (!token || selected?.token !== token || selected.episodeId !== episodeId)
    return;
  const cache = getMobileMediaCache();
  if (cache.getAdmission() !== selected.admission) return;
  const descriptor = createMediaDescriptor(
    selected.uri,
    authService.getBaseUrl(),
  );
  return descriptor && cache.warm.peek(descriptor)?.result.file
    ? selected
    : undefined;
}

export function resolvePodcastArtworkPreviewUpgrade(
  episodeId: number,
  previewUri: string,
): string | undefined {
  const episode = { id: episodeId };
  const thumbnail = resolvePodcastArtworkDescriptor(episode, {
    displayVariant: "thumb",
  }).displayUrls[0];
  // Only upgrade known variants of this episode's artwork. A feed thumbnail or
  // arbitrary publisher image is not proof of the episode's large-image identity.
  return previewUri === thumbnail
    ? resolvePodcastArtworkDescriptor(episode).displayUrls[0]
    : undefined;
}

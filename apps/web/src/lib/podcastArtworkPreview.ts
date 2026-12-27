import { authService } from "@noquitlingo/api";
import { useCacheAdmission } from "@noquitlingo/shared";
import {
  createMediaDescriptor,
  podcastArtworkRetentionKey,
} from "@noquitlingo/shared/client-cache";
import { resolveBackendOrigin } from "../utils/backendEndpoint";
import { getWebMediaCache } from "./webClientCache";

type Admission = ReturnType<
  ReturnType<typeof getWebMediaCache>["getAdmission"]
>;

// A single navigation hint, not a file lease. History stores only the token;
// the receiving player acquires its own lease from the admitted media cache.
let sequence = 0;
let selected:
  | {
      token: number;
      episodeId: number;
      uri: string;
      descriptor: string;
      admission: Admission;
      isCurrent: () => boolean;
    }
  | undefined;

export function preparePodcastArtworkPreview(
  episodeId: number,
  uri: string | undefined,
): number | undefined {
  selected = undefined;
  if (!uri) return;
  const backend = resolveBackendOrigin();
  if (!podcastArtworkRetentionKey(uri, backend)) return;
  const cache = getWebMediaCache();
  const admission = cache.getAdmission();
  const descriptor = createMediaDescriptor(uri, backend);
  if (
    !admission.scope ||
    !descriptor ||
    !cache.warm.peek(descriptor)?.result.file
  )
    return;
  selected = {
    token: ++sequence,
    episodeId,
    uri,
    descriptor,
    admission,
    isCurrent: authService.captureLocalAdmissionGuard(),
  };
  return selected.token;
}

export function usePodcastArtworkPreview(episodeId: number, token: unknown) {
  const cache = getWebMediaCache();
  const admission = useCacheAdmission(cache);
  return selected &&
    selected.episodeId === episodeId &&
    selected.token === token &&
    selected.admission === admission &&
    selected.isCurrent() &&
    cache.warm.peek(selected.descriptor)?.result.file
    ? selected.uri
    : undefined;
}

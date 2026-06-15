import { getApiBaseUrl } from "../../lib/platform-init";
import type { UnifiedSourceType } from "./unifiedPlayerTypes";
import { normalizeAudioUrl } from "./unifiedPlayerUtils";

export function resolveUnifiedPlayerPlaybackUrl({
  sourceType,
  contentId,
  serverAudioUrl,
  downloadedAudioPath,
  podcastDownloadScopeReady = true,
}: {
  sourceType: UnifiedSourceType;
  contentId?: string | null;
  serverAudioUrl?: string | null;
  downloadedAudioPath?: string | null;
  podcastDownloadScopeReady?: boolean;
}) {
  if (sourceType === "podcast") {
    if (!podcastDownloadScopeReady) return null;
    return normalizeAudioUrl(downloadedAudioPath) || normalizeAudioUrl(serverAudioUrl);
  }

  const normalized = normalizeAudioUrl(serverAudioUrl);
  if (normalized) return normalized;
  if (!contentId) return null;
  return `${getApiBaseUrl()}/api/content/audiobook/${encodeURIComponent(contentId)}/audio?track=0`;
}

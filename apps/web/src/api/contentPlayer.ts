import { apiGet } from "./auth";
import { tryGetDesktopLocalAudiobookBundle } from "./audiobookLocalContent";

export const getContentPlayerBundle = async (
  sourceType: string,
  contentId: string,
  params?: URLSearchParams,
  options?: RequestInit,
) => {
  const query = params?.toString() ? `?${params.toString()}` : "";
  const path = `/api/content/player/${encodeURIComponent(sourceType)}/${encodeURIComponent(contentId)}${query}`;

  if (sourceType === "audiobook") {
    // The local provider route is intentionally unauthenticated and contains
    // only device-local content. Progress is loaded separately from the active
    // account backend by the player hook.
    const localPath = `/api/content/audiobook/${encodeURIComponent(contentId)}${query}`;
    const localBundle = await tryGetDesktopLocalAudiobookBundle(
      localPath,
      options,
    );
    if (localBundle !== null) {
      return localBundle;
    }
  }

  return apiGet(path, options);
};

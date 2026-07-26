import type { AudiobookContentOrigin } from "./audiobook";
import { apiGet } from "./auth";
import { tryGetDesktopLocalAudiobookBundle } from "./audiobookLocalContent";

export interface ContentPlayerRequestOptions extends RequestInit {
  audiobookOrigin?: AudiobookContentOrigin;
}

export const getContentPlayerBundle = async (
  sourceType: string,
  contentId: string,
  params?: URLSearchParams,
  options?: ContentPlayerRequestOptions,
) => {
  const query = params?.toString() ? `?${params.toString()}` : "";
  const path = `/api/content/player/${encodeURIComponent(sourceType)}/${encodeURIComponent(contentId)}${query}`;
  const { audiobookOrigin = "auto", ...requestOptions } = options || {};
  const fetchOptions = options ? requestOptions : undefined;

  if (sourceType === "audiobook" && audiobookOrigin !== "remote") {
    // The local provider route is intentionally unauthenticated and contains
    // only device-local content. Progress is loaded separately from the active
    // account backend by the player hook.
    const localPath = `/api/content/audiobook/${encodeURIComponent(contentId)}${query}`;
    const localBundle = await tryGetDesktopLocalAudiobookBundle(
      localPath,
      fetchOptions,
    );
    if (localBundle !== null) {
      return localBundle;
    }
    if (audiobookOrigin === "local") {
      throw new Error("This audiobook is no longer available on this device.");
    }
  }

  return apiGet(path, fetchOptions);
};

import { resolveAssetUrl } from "../../utils/navHelpers";

type SourceShelfCoverCandidate = {
  cover_url?: string | null;
  cover?: {
    thumbnail_url?: string | null;
    image_url?: string | null;
  } | null;
};

export const resolveSourceCoverUrl = (value?: string | null) => {
  const trimmed = (value || "").trim();
  if (!trimmed) {
    return undefined;
  }

  return resolveAssetUrl(trimmed);
};

export const resolveSourceShelfCoverUrl = (item: SourceShelfCoverCandidate) =>
  resolveSourceCoverUrl(item.cover?.thumbnail_url ?? item.cover_url);

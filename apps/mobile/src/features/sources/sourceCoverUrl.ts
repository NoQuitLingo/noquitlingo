import { resolveAssetUrl } from "../../utils/navHelpers";

type SourceShelfCoverCandidate = {
  thumbnail_url?: string | null;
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
  if (/^data:image\//i.test(trimmed) || /^image\/[\w.+-]+;base64,/i.test(trimmed)) {
    return undefined;
  }

  return resolveAssetUrl(trimmed);
};

export const resolveSourceListCoverUrl = (
  item: SourceShelfCoverCandidate,
  resolver: (value?: string | null) => string | undefined = resolveSourceCoverUrl,
) =>
  resolver(item.cover?.thumbnail_url) ||
  resolver(item.thumbnail_url) ||
  resolver(item.cover_url) ||
  undefined;

export const resolveSourceShelfCoverUrl = (item: SourceShelfCoverCandidate) =>
  resolveSourceListCoverUrl(item);

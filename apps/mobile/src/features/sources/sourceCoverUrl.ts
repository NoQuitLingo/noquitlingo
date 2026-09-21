import { resolveAssetUrl } from "../../utils/navHelpers";

type SourceListCoverCandidate = {
  artwork?: {
    thumbnail_url?: string | null;
    image_url?: string | null;
  } | null;
  thumbnail_url?: string | null;
  image_url?: string | null;
  artwork_url?: string | null;
  cover_image_url?: string | null;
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
  if (
    /^data:image\//i.test(trimmed) ||
    /^image\/[\w.+-]+;base64,/i.test(trimmed)
  ) {
    return undefined;
  }

  return resolveAssetUrl(trimmed);
};

export const resolveSourceListCoverUrl = (
  item: SourceListCoverCandidate,
  resolver: (
    value?: string | null,
  ) => string | undefined = resolveSourceCoverUrl,
) =>
  resolver(item.artwork?.thumbnail_url) ||
  resolver(item.cover?.thumbnail_url) ||
  resolver(item.thumbnail_url) ||
  resolver(item.artwork?.image_url) ||
  resolver(item.image_url) ||
  resolver(item.artwork_url) ||
  resolver(item.cover_image_url) ||
  resolver(item.cover_url) ||
  undefined;

export const resolveSourceLargeCoverUrl = (
  item: SourceListCoverCandidate,
  resolver: (
    value?: string | null,
  ) => string | undefined = resolveSourceCoverUrl,
) =>
  resolver(item.artwork?.image_url) ||
  resolver(item.cover?.image_url) ||
  resolver(item.image_url) ||
  resolver(item.artwork_url) ||
  resolver(item.cover_image_url) ||
  resolver(item.cover_url) ||
  resolver(item.artwork?.thumbnail_url) ||
  resolver(item.cover?.thumbnail_url) ||
  resolver(item.thumbnail_url) ||
  undefined;

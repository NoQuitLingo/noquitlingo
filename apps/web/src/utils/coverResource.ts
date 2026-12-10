import { resolveCoverImageUrl } from "./mediaUrl";

export type CoverLike = {
  artwork?: {
    thumbnail_url?: string | null;
    image_url?: string | null;
    version?: string | null;
  } | null;
  cover?: {
    thumbnail_url?: string | null;
    image_url?: string | null;
  } | null;
  thumbnail_url?: string | null;
  image_url?: string | null;
  artwork_url?: string | null;
  cover_image_url?: string | null;
  cover_url?: string | null;
};

const cleanOptionalString = (value: unknown): string | undefined => {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed || undefined;
};

const isInlineImageCandidate = (value: string): boolean =>
  /^data:image\//i.test(value) || /^image\/[\w.+-]+;base64,/i.test(value);

const resolveFirstCoverCandidate = (candidates: Array<string | undefined>) => {
  const candidate = candidates.find(
    (value) => value && !isInlineImageCandidate(value),
  );

  return candidate ? resolveCoverImageUrl(candidate) : undefined;
};

export const resolveListCoverImageUrl = (
  item: CoverLike | null | undefined,
): string | undefined => {
  if (!item) {
    return undefined;
  }

  return resolveFirstCoverCandidate([
    cleanOptionalString(item.artwork?.thumbnail_url),
    cleanOptionalString(item.cover?.thumbnail_url),
    cleanOptionalString(item.thumbnail_url),
    cleanOptionalString(item.cover_image_url),
    cleanOptionalString(item.artwork?.image_url),
    cleanOptionalString(item.image_url),
    cleanOptionalString(item.artwork_url),
    cleanOptionalString(item.cover_url),
  ]);
};

/** A feed thumbnail and an episode thumbnail can proxy the exact same image.
 * Share the feed key when the publisher source agrees, not merely on feed ID. */
export function resolvePodcastEpisodeListCover(
  episode: CoverLike | null | undefined,
  feedCover: string | undefined,
  feedSource?: string | null,
): string | undefined {
  const episodeSource =
    cleanOptionalString(episode?.artwork?.image_url) ??
    cleanOptionalString(episode?.image_url);
  const feedImage = resolveListCoverImageUrl({ image_url: feedCover });
  const distinctEpisodeCover = resolveListCoverImageUrl(episode);
  return episodeSource &&
    episodeSource === (cleanOptionalString(feedSource) ?? feedCover)
    ? (feedImage ?? distinctEpisodeCover)
    : (distinctEpisodeCover ?? feedImage);
}

export const resolveLargeCoverImageUrl = (
  item: CoverLike | null | undefined,
): string | undefined => {
  if (!item) {
    return undefined;
  }

  return resolveFirstCoverCandidate([
    cleanOptionalString(item.artwork?.image_url),
    cleanOptionalString(item.cover?.image_url),
    cleanOptionalString(item.image_url),
    cleanOptionalString(item.artwork_url),
    cleanOptionalString(item.cover_image_url),
    cleanOptionalString(item.cover_url),
    cleanOptionalString(item.artwork?.thumbnail_url),
    cleanOptionalString(item.cover?.thumbnail_url),
    cleanOptionalString(item.thumbnail_url),
  ]);
};

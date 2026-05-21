type ShelfCoverCandidate = {
  item_db_id?: number;
  cover_url?: string | null;
  cover?: {
    thumbnail_url?: string | null;
  } | null;
};

export const hasStructuredShelfThumbnail = (item: ShelfCoverCandidate) =>
  typeof item.cover?.thumbnail_url === "string" &&
  item.cover.thumbnail_url.trim().length > 0;

export const hasShelfListCover = (item: ShelfCoverCandidate) => {
  if (hasStructuredShelfThumbnail(item)) {
    return true;
  }
  return typeof item.cover_url === "string" && item.cover_url.trim().length > 0;
};

export const needsShelfCoverHydration = (items: ShelfCoverCandidate[]) =>
  items.length > 0 && items.some((item) => !hasShelfListCover(item));

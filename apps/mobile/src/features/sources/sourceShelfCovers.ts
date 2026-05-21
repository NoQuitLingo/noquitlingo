type ShelfItemWithCover = {
  item_db_id: number;
  cover_url?: string | null;
  cover?: {
    thumbnail_url?: string | null;
    image_url?: string | null;
    version?: string | null;
  } | null;
};

type ShelfCoverCacheEntry = Pick<ShelfItemWithCover, "cover" | "cover_url">;

const hasThumbnail = (item: Pick<ShelfItemWithCover, "cover">) =>
  typeof item.cover?.thumbnail_url === "string" &&
  item.cover.thumbnail_url.trim().length > 0;

export function mergeShelfItemsWithCoverHydration<T extends ShelfItemWithCover>(
  items: T[],
  hydratedItems: ShelfItemWithCover[],
): T[] {
  const coverByItemId = new Map<number, ShelfCoverCacheEntry>();

  for (const item of hydratedItems) {
    const cover =
      typeof item.cover_url === "string" ? item.cover_url.trim() : "";
    if (cover || hasThumbnail(item)) {
      const entry: ShelfCoverCacheEntry = {
        cover_url: cover || null,
      };
      if (item.cover !== undefined) {
        entry.cover = item.cover ?? null;
      }
      coverByItemId.set(item.item_db_id, entry);
    }
  }

  if (coverByItemId.size === 0) {
    return items;
  }

  return items.map((item) => {
    const existingCover =
      typeof item.cover_url === "string" ? item.cover_url.trim() : "";
    if (hasThumbnail(item)) {
      return item;
    }

    const hydrated = coverByItemId.get(item.item_db_id);
    if (!hydrated) {
      return item;
    }

    if (existingCover && !hasThumbnail(hydrated)) {
      return item;
    }

    const nextItem = {
      ...item,
      cover_url: item.cover_url ?? hydrated.cover_url ?? null,
    };
    if (hydrated.cover !== undefined || item.cover !== undefined) {
      nextItem.cover = hydrated.cover ?? item.cover ?? null;
    }
    return nextItem;
  });
}

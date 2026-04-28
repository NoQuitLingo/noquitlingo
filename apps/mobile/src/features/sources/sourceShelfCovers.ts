type ShelfItemWithCover = {
  item_db_id: number;
  cover_url?: string | null;
};

export function mergeShelfItemsWithCoverHydration<T extends ShelfItemWithCover>(
  items: T[],
  hydratedItems: ShelfItemWithCover[],
): T[] {
  const coverByItemId = new Map<number, string>();

  for (const item of hydratedItems) {
    const cover =
      typeof item.cover_url === "string" ? item.cover_url.trim() : "";
    if (cover) {
      coverByItemId.set(item.item_db_id, cover);
    }
  }

  if (coverByItemId.size === 0) {
    return items;
  }

  return items.map((item) => {
    const existingCover =
      typeof item.cover_url === "string" ? item.cover_url.trim() : "";
    if (existingCover) {
      return item;
    }

    const hydratedCover = coverByItemId.get(item.item_db_id);
    if (!hydratedCover) {
      return item;
    }

    return {
      ...item,
      cover_url: hydratedCover,
    };
  });
}

export type EpubTocItem = {
  id: string;
  title: string;
  href?: string | null;
  source_id?: string | null;
  chapter_index?: number | null;
  fragment?: string | null;
  children?: EpubTocItem[] | null;
};

export type FlattenedEpubTocItem = {
  item: EpubTocItem;
  depth: number;
  parentIds: string[];
};

export type NavigableEpubTocNeighbor = {
  item: EpubTocItem;
  sourceId: string;
};

function getChildren(item: EpubTocItem): EpubTocItem[] {
  return Array.isArray(item.children) ? item.children : [];
}

function hasSourceId(item: EpubTocItem): boolean {
  return typeof item.source_id === "string" && item.source_id.trim().length > 0;
}

export function flattenEpubToc(
  items: EpubTocItem[] | null | undefined,
  depth = 0,
  parentIds: string[] = [],
): FlattenedEpubTocItem[] {
  if (!Array.isArray(items)) {
    return [];
  }

  return items.flatMap((item) => [
    { item, depth, parentIds },
    ...flattenEpubToc(getChildren(item), depth + 1, [...parentIds, item.id]),
  ]);
}

export function findActiveEpubTocItem(
  items: EpubTocItem[] | null | undefined,
  sourceId: string | null | undefined,
): EpubTocItem | null {
  if (!sourceId || !Array.isArray(items)) {
    return null;
  }

  for (const item of items) {
    if (item.source_id === sourceId) {
      return item;
    }
    const childMatch = findActiveEpubTocItem(getChildren(item), sourceId);
    if (childMatch) {
      return childMatch;
    }
  }

  return null;
}

export function countNavigableEpubTocItems(
  items: EpubTocItem[] | null | undefined,
): number {
  if (!Array.isArray(items)) {
    return 0;
  }

  return items.reduce(
    (count, item) =>
      count +
      (hasSourceId(item) ? 1 : 0) +
      countNavigableEpubTocItems(getChildren(item)),
    0,
  );
}

export function getAdjacentNavigableEpubTocItems(
  items: EpubTocItem[] | null | undefined,
  sourceId: string | null | undefined,
): { previous: NavigableEpubTocNeighbor | null; next: NavigableEpubTocNeighbor | null } {
  const normalizedSourceId = sourceId?.trim();
  if (!normalizedSourceId) {
    return { previous: null, next: null };
  }

  const navigableItems = flattenEpubToc(items)
    .map(({ item }) => {
      const itemSourceId = item.source_id?.trim();
      return itemSourceId ? { item, sourceId: itemSourceId } : null;
    })
    .filter((item): item is NavigableEpubTocNeighbor => item !== null);
  const activeIndex = navigableItems.findIndex(
    (item) => item.sourceId === normalizedSourceId,
  );

  if (activeIndex < 0) {
    return { previous: null, next: null };
  }

  return {
    previous: activeIndex > 0 ? navigableItems[activeIndex - 1] : null,
    next:
      activeIndex < navigableItems.length - 1
        ? navigableItems[activeIndex + 1]
        : null,
  };
}

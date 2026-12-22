import type { I18nRuntime } from "@noquitlingo/i18n";

export type EpubTocLocalization = Pick<I18nRuntime, "formatter" | "t">;

export type EpubTocItem = {
  id: string;
  title: string;
  href?: string | null;
  source_id?: string | null;
  chapter_index?: number | null;
  fragment?: string | null;
  children?: EpubTocItem[] | null;
};

export type EpubTocUnit = {
  index?: number | null;
  title: string;
  source_id?: string | null;
};

export type EpubTocUnitGroup<TUnit extends EpubTocUnit = EpubTocUnit> = {
  id: string;
  title: string;
  tocItem?: EpubTocItem | null;
  units: TUnit[];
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

function parseSourceIdIndex(
  sourceId: string | null | undefined,
): number | null {
  const value = sourceId?.trim();
  if (!value) return null;
  const match = value.match(/:(\d+)$/);
  if (!match) return null;
  const index = Number(match[1]);
  return Number.isFinite(index) ? index : null;
}

function getTocItemIndex(item: EpubTocItem): number | null {
  const explicit = Number(item.chapter_index);
  if (Number.isFinite(explicit)) {
    return explicit;
  }
  return parseSourceIdIndex(item.source_id);
}

function getUnitIndex(unit: EpubTocUnit): number | null {
  const explicit = Number(unit.index);
  if (Number.isFinite(explicit)) {
    return explicit;
  }
  return parseSourceIdIndex(unit.source_id);
}

function sortedUnits<TUnit extends EpubTocUnit>(
  units: TUnit[],
  localization: EpubTocLocalization,
): TUnit[] {
  return [...units].sort((a, b) => {
    const aIndex = getUnitIndex(a);
    const bIndex = getUnitIndex(b);
    if (aIndex !== null && bIndex !== null) return aIndex - bIndex;
    if (aIndex !== null) return -1;
    if (bIndex !== null) return 1;
    return localization.formatter.compare(a.title, b.title);
  });
}

function getNavigableTocSections(items: EpubTocItem[]) {
  return flattenEpubToc(items)
    .map(({ item }) => {
      const index = getTocItemIndex(item);
      return index === null ? null : { item, index };
    })
    .filter(
      (entry): entry is { item: EpubTocItem; index: number } => entry !== null,
    )
    .sort((a, b) => a.index - b.index);
}

function sourceIdKey(value: string | null | undefined): string | null {
  const sourceId = value?.trim();
  return sourceId || null;
}

function unitToGeneratedTocItem(unit: EpubTocUnit): EpubTocItem {
  const sourceId = sourceIdKey(unit.source_id);
  const index = getUnitIndex(unit);
  const idSuffix = sourceId || (index !== null ? String(index) : unit.title);
  return {
    id: `generated-unit-${idSuffix}`,
    title: unit.title,
    source_id: sourceId,
    chapter_index: index,
    children: [],
  };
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

export function groupEpubUnitsByToc<TUnit extends EpubTocUnit>(
  toc: EpubTocItem[] | null | undefined,
  units: TUnit[] | null | undefined,
  localization: EpubTocLocalization,
): EpubTocUnitGroup<TUnit>[] {
  const orderedUnits = sortedUnits(
    Array.isArray(units) ? units : [],
    localization,
  );
  if (orderedUnits.length === 0) return [];

  const tocItems = Array.isArray(toc) ? toc : [];
  const sections = getNavigableTocSections(tocItems);
  if (sections.length === 0) {
    return [
      {
        id: "generated-sections",
        title: localization.t("reading:toc.generatedSections"),
        tocItem: null,
        units: orderedUnits,
      },
    ];
  }

  const groups: EpubTocUnitGroup<TUnit>[] = [];
  const firstSectionIndex = sections[0].index;
  const frontMatter = orderedUnits.filter((unit) => {
    const index = getUnitIndex(unit);
    return index !== null && index < firstSectionIndex;
  });
  if (frontMatter.length > 0) {
    groups.push({
      id: "generated-front-matter",
      title: localization.t("reading:toc.frontMatter"),
      tocItem: null,
      units: frontMatter,
    });
  }

  sections.forEach((section, position) => {
    const next = sections[position + 1];
    const sectionUnits = orderedUnits.filter((unit) => {
      const index = getUnitIndex(unit);
      if (index === null) return false;
      return index >= section.index && (!next || index < next.index);
    });
    if (sectionUnits.length === 0) return;
    groups.push({
      id: section.item.id,
      title: section.item.title,
      tocItem: section.item,
      units: sectionUnits,
    });
  });

  const groupedSourceIds = new Set(
    groups
      .flatMap((group) =>
        group.units.map((unit) => sourceIdKey(unit.source_id)),
      )
      .filter(Boolean),
  );
  const ungrouped = orderedUnits.filter((unit) => {
    const sourceId = sourceIdKey(unit.source_id);
    return sourceId
      ? !groupedSourceIds.has(sourceId)
      : getUnitIndex(unit) === null;
  });
  if (ungrouped.length > 0) {
    groups.push({
      id: "generated-additional-sections",
      title: localization.t("reading:toc.additionalSections"),
      tocItem: null,
      units: ungrouped,
    });
  }

  return groups;
}

export function buildEnrichedEpubToc(
  toc: EpubTocItem[] | null | undefined,
  units: EpubTocUnit[] | null | undefined,
  localization: EpubTocLocalization,
): EpubTocItem[] {
  const tocItems = Array.isArray(toc) ? toc : [];
  const orderedUnits = sortedUnits(
    Array.isArray(units) ? units : [],
    localization,
  );
  if (orderedUnits.length === 0) return tocItems;

  const sections = getNavigableTocSections(tocItems);
  if (sections.length === 0) {
    return orderedUnits.map(unitToGeneratedTocItem);
  }

  const rangeByItem = new Map<
    EpubTocItem,
    { start: number; end: number | null }
  >();
  sections.forEach((section, position) => {
    rangeByItem.set(section.item, {
      start: section.index,
      end: sections[position + 1]?.index ?? null,
    });
  });

  const representedSourceIds = new Set(
    flattenEpubToc(tocItems)
      .map(({ item }) => sourceIdKey(item.source_id))
      .filter((sourceId): sourceId is string => sourceId !== null),
  );

  const supplementUnitsForItem = (item: EpubTocItem) => {
    const range = rangeByItem.get(item);
    if (!range) return [];
    return orderedUnits.filter((unit) => {
      const sourceId = sourceIdKey(unit.source_id);
      if (sourceId && representedSourceIds.has(sourceId)) return false;
      const index = getUnitIndex(unit);
      if (index === null) return false;
      return index >= range.start && (range.end === null || index < range.end);
    });
  };

  const enrichItem = (item: EpubTocItem): EpubTocItem => {
    const officialChildren = (
      Array.isArray(item.children) ? item.children : []
    ).map(enrichItem);
    const generatedChildren = supplementUnitsForItem(item).map(
      unitToGeneratedTocItem,
    );
    return {
      ...item,
      children: [...officialChildren, ...generatedChildren],
    };
  };

  const firstSectionIndex = sections[0].index;
  const frontMatterChildren = orderedUnits
    .filter((unit) => {
      const sourceId = sourceIdKey(unit.source_id);
      if (sourceId && representedSourceIds.has(sourceId)) return false;
      const index = getUnitIndex(unit);
      return index !== null && index < firstSectionIndex;
    })
    .map(unitToGeneratedTocItem);

  return [
    ...(frontMatterChildren.length > 0
      ? [
          {
            id: "generated-front-matter",
            title: localization.t("reading:toc.frontMatter"),
            children: frontMatterChildren,
          },
        ]
      : []),
    ...tocItems.map(enrichItem),
  ];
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
): {
  previous: NavigableEpubTocNeighbor | null;
  next: NavigableEpubTocNeighbor | null;
} {
  const normalizedSourceId = sourceId?.trim();
  if (!normalizedSourceId) {
    return { previous: null, next: null };
  }

  const seenSourceIds = new Set<string>();
  const navigableItems = flattenEpubToc(items)
    .map(({ item }) => {
      const itemSourceId = item.source_id?.trim();
      return itemSourceId ? { item, sourceId: itemSourceId } : null;
    })
    .filter((item): item is NavigableEpubTocNeighbor => item !== null)
    .filter(({ sourceId: itemSourceId }) => {
      if (seenSourceIds.has(itemSourceId)) {
        return false;
      }
      seenSourceIds.add(itemSourceId);
      return true;
    });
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

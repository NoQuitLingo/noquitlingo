export type EpubContinueStackTransition = "completed_to_next";

export interface EpubNextChapterHandoff {
  kind: EpubContinueStackTransition;
  completed_source_id: string;
  completed_unit_index: number;
  completed_chapter_title?: string | null;
  completed_subtitle: string;
}

export interface EpubContinueGroupingRecord {
  source_type: string;
  content_id?: string | number | null;
  source_card_id?: string | null;
  mode?: string | null;
  updated_at?: string | null;
  next_chapter_handoff?: EpubNextChapterHandoff | null;
}

export type StackableContinueItem<T extends object> = T & {
  stackedItems?: T[];
  stackCount?: number;
  stackTransition?: EpubContinueStackTransition;
};

export function applyEpubNextChapterHandoff<
  T extends {
    id: string;
    subtitle: string;
    chapterBadge?: string;
    progress?: number;
  },
>(
  record: EpubContinueGroupingRecord,
  nextItem: T,
  formatChapterBadge: (chapterNumber: number) => string,
): StackableContinueItem<T> {
  const handoff = record.next_chapter_handoff;
  if (!handoff || handoff.kind !== "completed_to_next") return nextItem;

  const completedItem = {
    ...nextItem,
    id: `${nextItem.id}:completed:${handoff.completed_source_id}`,
    subtitle: handoff.completed_subtitle,
    chapterBadge: formatChapterBadge(handoff.completed_unit_index + 1),
    progress: 100,
  };
  return {
    ...nextItem,
    stackedItems: [completedItem, nextItem],
    stackCount: 2,
    stackTransition: handoff.kind,
  };
}

type OrderedEntry<T extends object> = {
  item: T;
  record: EpubContinueGroupingRecord;
  originalIndex: number;
  updatedAt: number;
};

const parseUpdatedAt = (value: string | null | undefined): number => {
  if (!value) return 0;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : 0;
};

const getEpubGroupKey = (record: EpubContinueGroupingRecord): string | null => {
  if (record.source_type !== "epub") return null;

  const sourceIdentity = String(
    record.source_card_id || record.content_id || "",
  ).trim();
  const mode = String(record.mode || "").trim();
  if (!sourceIdentity || !mode) return null;

  return `${sourceIdentity}\u0000${mode}`;
};

/**
 * Collapses unfinished EPUB units from the same book and learning mode into one
 * continue slot. The newest unit becomes the actionable front card while every
 * other source type keeps its own slot.
 */
export function groupEpubContinueItems<T extends object>(
  records: readonly EpubContinueGroupingRecord[],
  items: readonly T[],
): StackableContinueItem<T>[] {
  if (records.length !== items.length) {
    throw new RangeError(
      "Continue records and rendered items must stay aligned",
    );
  }

  const orderedEntries: OrderedEntry<T>[] = records
    .map((record, originalIndex) => ({
      item: items[originalIndex],
      record,
      originalIndex,
      updatedAt: parseUpdatedAt(record.updated_at),
    }))
    .sort(
      (left, right) =>
        right.updatedAt - left.updatedAt ||
        left.originalIndex - right.originalIndex,
    );

  const slots: Array<{ entries: OrderedEntry<T>[] }> = [];
  const epubSlots = new Map<string, { entries: OrderedEntry<T>[] }>();

  for (const entry of orderedEntries) {
    const groupKey = getEpubGroupKey(entry.record);
    if (!groupKey) {
      slots.push({ entries: [entry] });
      continue;
    }

    const existingSlot = epubSlots.get(groupKey);
    if (existingSlot) {
      existingSlot.entries.push(entry);
      continue;
    }

    const slot = { entries: [entry] };
    epubSlots.set(groupKey, slot);
    slots.push(slot);
  }

  return slots.map(({ entries }) => {
    const primary = entries[0].item;
    if (entries.length === 1) return primary;

    return {
      ...primary,
      stackedItems: entries.map((entry) => entry.item),
      stackCount: entries.length,
    };
  });
}

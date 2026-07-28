export interface EpubContinueGroupingRecord {
  source_type: string;
  content_id?: string | number | null;
  source_card_id?: string | null;
  mode?: string | null;
  updated_at?: string | null;
}

export type StackableContinueItem<T extends object> = T & {
  stackedItems?: T[];
  stackCount?: number;
};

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

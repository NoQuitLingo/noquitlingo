export interface VocabularyContextItem {
  id?: number;
  source_type: string;
  source_id?: string | null;
  source_title?: string | null;
  chapter_title?: string | null;
  source_label?: string | null;
  context_sentence: string;
  created_at: string;
  word?: string;
}

export interface VocabularyUsageGroup {
  sourceLabel: string;
  sourceType: string;
  createdAt: string;
  items: VocabularyContextItem[];
}

export const getVocabularySourceLabel = (item: VocabularyContextItem) =>
  item.chapter_title ||
  item.source_title ||
  item.source_label ||
  item.source_id ||
  item.source_type.replace(/_/g, " ");

export const groupVocabularyUsagesBySource = (
  usages: VocabularyContextItem[],
): VocabularyUsageGroup[] => {
  const groups = new Map<string, VocabularyUsageGroup>();

  usages.forEach((item) => {
    const sourceLabel = getVocabularySourceLabel(item);
    const key = `${item.source_type}::${item.source_id || sourceLabel}`;
    const existing = groups.get(key);

    if (existing) {
      existing.items.push(item);
      if (new Date(item.created_at) > new Date(existing.createdAt)) {
        existing.createdAt = item.created_at;
      }
      return;
    }

    groups.set(key, {
      sourceLabel,
      sourceType: item.source_type,
      createdAt: item.created_at,
      items: [item],
    });
  });

  return Array.from(groups.values()).sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
};

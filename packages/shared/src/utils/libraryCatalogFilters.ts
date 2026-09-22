import type {
  LocalSourceLibraryCollection,
  LocalSourceLibrarySource,
} from "@lumoralingo/api";

export interface LibraryCatalogCollectionOption {
  count: number;
  key: string;
  label: string;
  matchRules: LocalSourceLibraryCollection["match_rules"];
  summary?: string | null;
}

export const buildLibraryCatalogCollectionOptions = (
  source: LocalSourceLibrarySource | null | undefined,
): LibraryCatalogCollectionOption[] =>
  (source?.library_collections ?? [])
    .filter((collection) => collection.item_count > 0)
    .sort(
      (left, right) =>
        Number(left.collection_key === "system:unclassified") -
        Number(right.collection_key === "system:unclassified"),
    )
    .map((collection) => ({
      count: collection.item_count,
      key: collection.collection_key,
      label: collection.title,
      matchRules: collection.match_rules,
      summary: collection.summary,
    }));

export const libraryCatalogItemMatchesCollection = (
  itemId: string,
  collection: LibraryCatalogCollectionOption,
): boolean => collection.matchRules?.item_ids?.includes(itemId) ?? false;

const normalizeLibrarySearchText = (value: string, locale: string): string =>
  value.normalize("NFKC").toLocaleLowerCase(locale);

export const matchesLibraryCatalogSearch = ({
  fields,
  locale,
  query,
}: {
  fields: readonly (string | null | undefined)[];
  locale: string;
  query: string;
}): boolean => {
  const terms = normalizeLibrarySearchText(query, locale)
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (terms.length === 0) return true;

  const searchableText = fields
    .filter((value): value is string => typeof value === "string")
    .map((value) => normalizeLibrarySearchText(value, locale))
    .join("\n");
  return terms.every((term) => searchableText.includes(term));
};

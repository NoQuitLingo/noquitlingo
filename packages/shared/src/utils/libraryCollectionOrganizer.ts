import type {
  LibraryCollectionAIPendingPreviewResponse,
  LocalSourceLibrarySource,
} from "@lumoralingo/api";

export const MAX_AI_PREVIEW_BOOKS = 300;

export const itemCountForSource = (source: LocalSourceLibrarySource) =>
  source.item_count ?? source.items?.length ?? 0;

export const hasConfirmedIntentScheme = (source: LocalSourceLibrarySource) =>
  (source.library_collections ?? []).some(
    (collection) => collection.origin === "intent_llm",
  );

export const pendingItemCount = (source: LocalSourceLibrarySource) =>
  source.classification_status?.status === "awaiting_manual"
    ? source.classification_status.pending_item_count
    : 0;

export const pendingItemIdsFromPreview = (
  preview: LibraryCollectionAIPendingPreviewResponse,
) =>
  Array.from(
    new Set([
      ...(preview.existing_collections ?? []).flatMap(
        (collection) => collection.item_ids ?? [],
      ),
      ...(preview.proposed_collections ?? []).flatMap(
        (collection) => collection.item_ids ?? [],
      ),
      ...(preview.unclassified_items ?? []).map((book) => book.item_id),
    ]),
  ).sort();

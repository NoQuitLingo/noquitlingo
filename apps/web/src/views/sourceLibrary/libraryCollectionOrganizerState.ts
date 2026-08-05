import type { LocalSourceLibrarySource } from "@lumoralingo/api";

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

import type {
  LibraryCollectionAIPendingPreviewResponse,
  LibraryCollectionAIPreviewRequest,
  LibraryCollectionAIPreviewResponse,
  LocalSourceLibrarySource,
} from "@lumoralingo/api";

import type { I18nRuntime } from "@lumoralingo/i18n";

export const MAX_AI_PREVIEW_BOOKS = 300;

/** Keep only the previous proposal's decision context, not item metadata or diagnostics. */
export const libraryCollectionPreviewContext = (
  preview: LibraryCollectionAIPreviewResponse,
): NonNullable<LibraryCollectionAIPreviewRequest["previous_preview"]> => ({
  instruction: preview.instruction,
  collections: (preview.collections ?? []).map((collection) => ({
    title: collection.title,
    summary: collection.summary,
    item_ids: collection.item_ids ?? [],
  })),
  unclassified_item_ids: (preview.unclassified_items ?? []).map(
    (item) => item.item_id,
  ),
});

export const supportsLibraryCollectionOrganizer = (
  source: LocalSourceLibrarySource | null | undefined,
) => {
  if (!source) return false;
  return (
    (source.source_id === "builtin:reading:local" &&
      source.source_type === "reading") ||
    (source.source_id === "builtin:visual-reading:local" &&
      source.source_type === "visual-reading") ||
    (source.source_id === "builtin:audiobook:local" &&
      source.source_type === "audiobook")
  );
};

export const libraryCollectionOrganizerTitle = (
  sourceType: string,
  mode: "initial" | "pending" | "reorganize",
  t: I18nRuntime["t"],
) => {
  const shelf = t(
    sourceType === "visual-reading"
      ? "sources:library.sourceTypes.visualReading"
      : sourceType === "audiobook"
        ? "sources:library.sourceTypes.audiobook"
        : "sources:library.sourceTypes.reading",
  );
  return t(
    mode === "pending"
      ? "sources:organizer.trigger.pendingTitle"
      : mode === "reorganize"
        ? "sources:organizer.trigger.reorganizeTitle"
        : "sources:organizer.trigger.organizeTitle",
    { shelf },
  );
};

export const libraryCollectionOrganizerExamples = (
  sourceType: string,
  t: I18nRuntime["t"],
) => {
  if (sourceType === "visual-reading") {
    return [
      {
        label: t("sources:organizer.examples.comicLabel"),
        instruction: t("sources:organizer.examples.comicInstruction"),
      },
    ];
  }
  if (sourceType === "audiobook") {
    return [
      {
        label: t("sources:organizer.examples.audioLabel"),
        instruction: t("sources:organizer.examples.audioInstruction"),
      },
    ];
  }
  return [
    {
      label: t("sources:organizer.examples.topicLabel"),
      instruction: t("sources:organizer.examples.topicInstruction"),
    },
    {
      label: t("sources:organizer.examples.levelLabel"),
      instruction: t("sources:organizer.examples.levelInstruction"),
    },
    {
      label: t("sources:organizer.examples.typeLabel"),
      instruction: t("sources:organizer.examples.typeInstruction"),
    },
  ];
};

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

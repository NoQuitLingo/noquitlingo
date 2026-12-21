import {
  DEFAULT_LEARNING_LANGUAGE,
  isLearningLanguage,
} from "@lumoralingo/language-core";

export type DictionarySourceSelectionSummary = {
  source_id: string;
  display_name?: string;
  format?: string;
  kind?: string;
  capabilities?: string[];
  status?: string;
  headword_language?: string;
  entry_languages?: string[];
  pronunciation_languages?: string[];
  translation_languages?: string[];
  is_synthetic?: boolean;
  license?: {
    redistributable?: boolean;
  } | null;
};

/** Pre-language catalogs and linked MDX grants belong to the English partition.
 * Neither an entry's original language nor its translations identify the index. */
export const matchesDictionaryLanguage = (
  headwordLanguage: string | undefined,
  learningLanguage: string | null = DEFAULT_LEARNING_LANGUAGE,
) =>
  isLearningLanguage(learningLanguage) &&
  (headwordLanguage === undefined ? "en" : headwordLanguage) ===
    learningLanguage;

const isReadyEntryDictionarySource = (
  source: DictionarySourceSelectionSummary,
) =>
  source.status === "ready" &&
  Array.isArray(source.capabilities) &&
  source.capabilities.includes("entry");

export const getDefaultDictionarySourceIds = (
  sources: DictionarySourceSelectionSummary[],
  learningLanguage: string | null = DEFAULT_LEARNING_LANGUAGE,
): string[] => {
  const readySources = sources.filter(
    (source) =>
      matchesDictionaryLanguage(source.headword_language, learningLanguage) &&
      isReadyEntryDictionarySource(source),
  );
  const freeSourceIds = readySources
    .filter(
      (source) =>
        (source.kind === "free" || source.license?.redistributable === true) &&
        !source.is_synthetic &&
        !source.translation_languages?.length,
    )
    .map((source) => source.source_id);

  return freeSourceIds.length > 0
    ? freeSourceIds
    : readySources
        .filter(
          (source) =>
            !source.is_synthetic &&
            source.kind !== "free" &&
            source.license?.redistributable !== true,
        )
        .map((source) => source.source_id);
};

export const normalizeDictionarySourceSelection = (
  sourceIds: string[],
  readySourceIds: string[],
) => {
  const readySourceIdSet = new Set(readySourceIds);
  const seen = new Set<string>();
  return sourceIds.filter((sourceId) => {
    if (!readySourceIdSet.has(sourceId) || seen.has(sourceId)) {
      return false;
    }
    seen.add(sourceId);
    return true;
  });
};

export const resolveDictionarySourceSelection = (
  configuredSourceIds: string[] | undefined,
  readySourceIds: string[],
  fallbackSourceIds: string[] = readySourceIds,
) =>
  normalizeDictionarySourceSelection(
    configuredSourceIds === undefined ? fallbackSourceIds : configuredSourceIds,
    readySourceIds,
  );

const insertSourceByPreferredOrder = (
  currentSourceIds: string[],
  sourceId: string,
  preferredOrderSourceIds: string[],
) => {
  const sourceOrderIndex = preferredOrderSourceIds.indexOf(sourceId);
  if (sourceOrderIndex < 0) {
    return [...currentSourceIds, sourceId];
  }

  const insertionIndex = currentSourceIds.findIndex((currentSourceId) => {
    const currentOrderIndex = preferredOrderSourceIds.indexOf(currentSourceId);
    return currentOrderIndex > sourceOrderIndex;
  });

  if (insertionIndex < 0) {
    return [...currentSourceIds, sourceId];
  }

  return [
    ...currentSourceIds.slice(0, insertionIndex),
    sourceId,
    ...currentSourceIds.slice(insertionIndex),
  ];
};

export const toggleDictionarySourceSelection = (
  currentSourceIds: string[],
  readySourceIds: string[],
  sourceId: string,
  preferredOrderSourceIds: string[] = currentSourceIds,
) => {
  if (!readySourceIds.includes(sourceId)) {
    return normalizeDictionarySourceSelection(currentSourceIds, readySourceIds);
  }

  const currentReadySourceIds = normalizeDictionarySourceSelection(
    currentSourceIds,
    readySourceIds,
  );
  const enabled = currentReadySourceIds.includes(sourceId);

  if (enabled) {
    return currentReadySourceIds.filter((item) => item !== sourceId);
  }

  return normalizeDictionarySourceSelection(
    insertSourceByPreferredOrder(
      currentReadySourceIds,
      sourceId,
      preferredOrderSourceIds,
    ),
    readySourceIds,
  );
};

export const setDictionarySourceSelectionEnabled = (
  currentSourceIds: string[],
  readySourceIds: string[],
  sourceId: string,
  enabled: boolean,
  preferredOrderSourceIds: string[] = currentSourceIds,
) => {
  const currentReadySourceIds = normalizeDictionarySourceSelection(
    currentSourceIds,
    readySourceIds,
  );
  const sourceAlreadyEnabled = currentReadySourceIds.includes(sourceId);

  if (enabled === sourceAlreadyEnabled) {
    return currentReadySourceIds;
  }

  return toggleDictionarySourceSelection(
    currentReadySourceIds,
    readySourceIds,
    sourceId,
    preferredOrderSourceIds,
  );
};

export const areDictionarySourceSelectionsEqual = (
  first: string[],
  second: string[],
) =>
  first.length === second.length &&
  first.every((sourceId, index) => sourceId === second[index]);

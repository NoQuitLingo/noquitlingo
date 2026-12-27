import { normalizeDictionarySourceSelection } from "@noquitlingo/shared";

export function reorderDictionarySourceSelection(
  currentSourceIds: string[],
  readySourceIds: string[],
  sourceId: string,
  targetSourceId: string,
) {
  const currentReadySourceIds = normalizeDictionarySourceSelection(
    currentSourceIds,
    readySourceIds,
  );
  const sourceIndex = currentReadySourceIds.indexOf(sourceId);
  const targetIndex = currentReadySourceIds.indexOf(targetSourceId);
  if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) {
    return currentReadySourceIds;
  }

  const nextSourceIds = [...currentReadySourceIds];
  const [movedSourceId] = nextSourceIds.splice(sourceIndex, 1);
  nextSourceIds.splice(targetIndex, 0, movedSourceId);
  return nextSourceIds;
}

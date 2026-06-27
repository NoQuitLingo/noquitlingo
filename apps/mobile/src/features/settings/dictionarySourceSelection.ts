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
  configuredSourceIds: string[],
  readySourceIds: string[],
) => {
  const normalizedSourceIds = normalizeDictionarySourceSelection(
    configuredSourceIds,
    readySourceIds,
  );
  return normalizedSourceIds.length > 0 ? normalizedSourceIds : readySourceIds;
};

export const toggleDictionarySourceSelection = (
  currentSourceIds: string[],
  readySourceIds: string[],
  sourceId: string,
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
    return currentReadySourceIds.length > 1
      ? currentReadySourceIds.filter((item) => item !== sourceId)
      : currentReadySourceIds;
  }

  return normalizeDictionarySourceSelection(
    [...currentReadySourceIds, sourceId],
    readySourceIds,
  );
};

export const setDictionarySourceSelectionEnabled = (
  currentSourceIds: string[],
  readySourceIds: string[],
  sourceId: string,
  enabled: boolean,
) => {
  if (!readySourceIds.includes(sourceId)) {
    return normalizeDictionarySourceSelection(currentSourceIds, readySourceIds);
  }

  const currentReadySourceIds = normalizeDictionarySourceSelection(
    currentSourceIds,
    readySourceIds,
  );
  const sourceAlreadyEnabled = currentReadySourceIds.includes(sourceId);

  if (enabled) {
    return sourceAlreadyEnabled
      ? currentReadySourceIds
      : normalizeDictionarySourceSelection(
          [...currentReadySourceIds, sourceId],
          readySourceIds,
        );
  }

  if (!sourceAlreadyEnabled || currentReadySourceIds.length <= 1) {
    return currentReadySourceIds;
  }

  return currentReadySourceIds.filter((item) => item !== sourceId);
};

export const areDictionarySourceSelectionsEqual = (
  first: string[],
  second: string[],
) =>
  first.length === second.length &&
  first.every((sourceId, index) => sourceId === second[index]);

interface BackgroundFetchParams {
  selectedWord: string | null;
  hasInspectorData: boolean;
  isInspecting: boolean;
  hasStarted: boolean;
}

export function shouldStartWordInspectorBackgroundFetch({
  selectedWord,
  hasInspectorData,
  isInspecting,
  hasStarted,
}: BackgroundFetchParams): boolean {
  return Boolean(selectedWord) && hasInspectorData && !isInspecting && !hasStarted;
}

export function scheduleWordInspectorBackgroundFetch(
  callback: () => void,
): () => void {
  const timer = setTimeout(callback, 0);
  return () => clearTimeout(timer);
}

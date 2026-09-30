import type { ClientReadCache } from "./clientReadCache";

/** Advisory evidence from an explicit foreground navigation, never cache order. */
export interface ReadingNavigationIntent {
  take(
    sourceId: string,
    signal: AbortSignal,
  ): { previousSourceId: string; previousRevision: string } | undefined;
  retire(): void;
}

export function createReadingNavigationIntent({
  cache,
  previousSourceId,
  previousRevision,
  nextSourceId,
  targetSourceId,
  isCurrent,
}: {
  cache: ClientReadCache;
  previousSourceId?: string | null;
  previousRevision?: string | null;
  nextSourceId?: string | null;
  targetSourceId?: string | null;
  isCurrent: () => boolean;
}): ReadingNavigationIntent | undefined {
  const admission = cache.getAdmission();
  if (
    !admission.scope?.trim() ||
    !previousSourceId ||
    !targetSourceId ||
    nextSourceId !== targetSourceId ||
    previousSourceId === targetSourceId ||
    previousSourceId !== previousSourceId.trim() ||
    targetSourceId !== targetSourceId.trim() ||
    !/^epub:.+:\d+$/.test(previousSourceId) ||
    !/^epub:.+:\d+$/.test(targetSourceId) ||
    previousRevision?.length !== 64 ||
    !/^[a-f0-9]{64}$/.test(previousRevision) ||
    !isCurrent()
  )
    return undefined;

  let retired = false;
  return {
    take(sourceId, signal) {
      const available = !retired;
      retired = true;
      if (
        !available ||
        signal.aborted ||
        sourceId !== targetSourceId ||
        cache.getAdmission() !== admission ||
        !isCurrent()
      )
        return undefined;
      return { previousSourceId, previousRevision };
    },
    retire() {
      retired = true;
    },
  };
}

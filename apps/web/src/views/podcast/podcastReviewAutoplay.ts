interface GetAutoplaySignalKeyParams {
  audioReady: boolean;
  reviewComplete: boolean;
  activeSignalKey: string | null;
  lastAutoplayKey: string | null;
}

export function getAutoplaySignalKey({
  audioReady,
  reviewComplete,
  activeSignalKey,
  lastAutoplayKey,
}: GetAutoplaySignalKeyParams): string | null {
  if (!audioReady || reviewComplete || !activeSignalKey) {
    return null;
  }

  return activeSignalKey !== lastAutoplayKey ? activeSignalKey : null;
}

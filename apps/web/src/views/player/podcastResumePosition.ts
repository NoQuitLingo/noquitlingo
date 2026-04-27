const toValidPosition = (value: unknown): number | null => {
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) && num >= 0 ? num : null;
};

export const mergePodcastResumePosition = (
  previousPosition: unknown,
  incomingPosition: unknown,
): number => {
  const incoming = toValidPosition(incomingPosition);
  return incoming ?? toValidPosition(previousPosition) ?? 0;
};

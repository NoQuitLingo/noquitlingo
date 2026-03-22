const toSafePosition = (value: unknown): number => {
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) && num > 0 ? num : 0;
};

export const mergePodcastResumePosition = (
  previousPosition: unknown,
  incomingPosition: unknown,
): number => {
  return Math.max(
    toSafePosition(previousPosition),
    toSafePosition(incomingPosition),
  );
};

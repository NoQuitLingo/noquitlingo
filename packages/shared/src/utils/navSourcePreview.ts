type NavPreviewSourceLike = {
  coverImage?: string | null;
};

export function pickRandomPreviewSources<T extends NavPreviewSourceLike>(
  sources: readonly T[],
  count: number,
  random: () => number = Math.random,
): T[] {
  const limit = Math.max(0, Math.floor(count));
  if (limit === 0) {
    return [];
  }

  const takeRandom = (pool: readonly T[], amount: number): T[] => {
    const remaining = [...pool];
    const selected: T[] = [];
    while (selected.length < amount && remaining.length > 0) {
      const raw = random();
      const normalized = Number.isFinite(raw)
        ? Math.min(Math.max(raw, 0), 0.999999999999)
        : 0;
      const index = Math.floor(normalized * remaining.length);
      const [item] = remaining.splice(index, 1);
      selected.push(item);
    }
    return selected;
  };

  const withCovers = sources.filter(
    (source) =>
      typeof source.coverImage === "string" &&
      source.coverImage.trim().length > 0,
  );
  const selected = takeRandom(withCovers, Math.min(limit, withCovers.length));

  if (selected.length >= limit) {
    return selected;
  }

  const selectedSet = new Set(selected);
  const fallbackPool = sources.filter((source) => !selectedSet.has(source));
  return selected.concat(takeRandom(fallbackPool, limit - selected.length));
}

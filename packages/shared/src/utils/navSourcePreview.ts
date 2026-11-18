type NavPreviewSourceLike = {
  coverImage?: string | null;
};

/** Keep a visit's selection stable across cache/network/overlay publications.
 * Sort by identity first so equivalent backend orderings produce the same cards,
 * while always returning the latest objects (titles, artwork and actions). */
export function pickStablePreviewSources<
  T extends NavPreviewSourceLike & { id: string },
>(sources: readonly T[], count: number, seed: number): T[] {
  let state = seed >>> 0;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
  const ordered = [...sources].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  return pickRandomPreviewSources(ordered, count, random);
}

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

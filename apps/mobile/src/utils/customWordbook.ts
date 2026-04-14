const WORD_PATTERN = /[a-zA-Z'-]+/g;

const normalizeToken = (token: string): string =>
  token.replace(/[^a-zA-Z'-]/g, "").toLowerCase();

export const toCustomWordbookSet = (words?: string[]): Set<string> => {
  if (!Array.isArray(words) || words.length === 0) {
    return new Set<string>();
  }

  const normalized = new Set<string>();
  words.forEach((entry) => {
    const matches = entry.match(WORD_PATTERN) || [];
    matches.forEach((token) => {
      const next = normalizeToken(token);
      if (next.length >= 2) {
        normalized.add(next);
      }
    });
  });

  return normalized;
};

export const extractCustomWordbookHighlights = (
  text: string,
  wordbookSet: Set<string>,
): Set<string> => {
  if (!text.trim() || wordbookSet.size === 0) {
    return new Set<string>();
  }

  const highlights = new Set<string>();
  const matches = text.match(WORD_PATTERN) || [];

  matches.forEach((token) => {
    const normalized = normalizeToken(token);
    if (wordbookSet.has(normalized)) {
      highlights.add(normalized);
    }
  });

  return highlights;
};

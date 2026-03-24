const WORD_PATTERN = /[a-zA-Z'-]+/g;

const normalizeToken = (token: string): string =>
  token.replace(/[^a-zA-Z'-]/g, "").toLowerCase();

export const parseCustomWordbookText = (text: string): string[] => {
  if (!text.trim()) {
    return [];
  }

  const words: string[] = [];
  const seen = new Set<string>();
  const matches = text.match(WORD_PATTERN) || [];

  matches.forEach((token) => {
    const normalized = normalizeToken(token);
    if (!normalized || normalized.length < 2 || seen.has(normalized)) {
      return;
    }
    seen.add(normalized);
    words.push(normalized);
  });

  return words;
};

export const toCustomWordbookSet = (words?: string[]): Set<string> => {
  if (!Array.isArray(words) || words.length === 0) {
    return new Set<string>();
  }
  return new Set(parseCustomWordbookText(words.join("\n")));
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

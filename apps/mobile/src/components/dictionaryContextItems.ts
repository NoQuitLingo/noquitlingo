export interface VocabularyContextItem {
  id?: number;
  source_type: string;
  source_id?: string | null;
  source_title?: string | null;
  chapter_title?: string | null;
  source_label?: string | null;
  context_sentence: string;
  created_at: string;
  word?: string;
}

export interface VocabularyUsageGroup {
  sourceLabel: string;
  sourceType: string;
  createdAt: string;
  items: VocabularyContextItem[];
}

const MARKDOWN_REGEX_CHARACTERS = /[.*+?^${}()|[\]\\]/g;
const VOCABULARY_WORD_CHARACTER = /[\p{L}\p{N}_]/u;
const VOCABULARY_WHITESPACE = /\s/u;
const VOCABULARY_APOSTROPHE = /['\u2018\u2019]/u;

const buildVocabularyTermPattern = (term: string): string => {
  const patternParts: string[] = [];
  let previousWasWhitespace = false;

  for (const character of term) {
    if (VOCABULARY_WHITESPACE.test(character)) {
      if (!previousWasWhitespace) patternParts.push("\\s+");
      previousWasWhitespace = true;
      continue;
    }

    previousWasWhitespace = false;
    patternParts.push(
      VOCABULARY_APOSTROPHE.test(character)
        ? "['\\u2018\\u2019]"
        : character.replace(MARKDOWN_REGEX_CHARACTERS, "\\$&"),
    );
  }

  return patternParts.join("");
};

export const emphasizeVocabularyTermInMarkdown = (
  contextSentence: string,
  selectedTerm: string | null | undefined,
): string => {
  const term = selectedTerm?.trim();
  if (!contextSentence || !term) return contextSentence;

  const pattern = new RegExp(buildVocabularyTermPattern(term), "giu");
  const termCharacters = Array.from(term);
  const needsLeadingBoundary = VOCABULARY_WORD_CHARACTER.test(
    termCharacters[0] || "",
  );
  const needsTrailingBoundary = VOCABULARY_WORD_CHARACTER.test(
    termCharacters[termCharacters.length - 1] || "",
  );

  return contextSentence.replace(
    pattern,
    (match: string, offset: number, source: string) => {
      const leadingCharacter = offset > 0 ? source[offset - 1] : "";
      const trailingCharacter = source[offset + match.length] || "";
      if (
        (needsLeadingBoundary &&
          VOCABULARY_WORD_CHARACTER.test(leadingCharacter)) ||
        (needsTrailingBoundary &&
          VOCABULARY_WORD_CHARACTER.test(trailingCharacter))
      ) {
        return match;
      }
      return `**${match}**`;
    },
  );
};

export const getVocabularySourceLabel = (item: VocabularyContextItem) =>
  item.chapter_title ||
  item.source_title ||
  item.source_label ||
  item.source_id ||
  item.source_type.replace(/_/g, " ");

export const getVocabularySourceDisplay = (item: VocabularyContextItem) => {
  const sourceTitle = item.source_title?.trim() || null;
  const chapterTitle = item.chapter_title?.trim() || null;
  const primaryTitle =
    sourceTitle ||
    chapterTitle ||
    item.source_label?.trim() ||
    item.source_id?.trim() ||
    item.source_type.replace(/_/g, " ");
  const secondaryTitle =
    sourceTitle &&
    chapterTitle &&
    sourceTitle.toLocaleLowerCase() !== chapterTitle.toLocaleLowerCase()
      ? chapterTitle
      : null;

  return { primaryTitle, secondaryTitle };
};

export const groupVocabularyUsagesBySource = (
  usages: VocabularyContextItem[],
): VocabularyUsageGroup[] => {
  const groups = new Map<string, VocabularyUsageGroup>();

  usages.forEach((item) => {
    const sourceLabel = getVocabularySourceLabel(item);
    const key = `${item.source_type}::${item.source_id || sourceLabel}`;
    const existing = groups.get(key);

    if (existing) {
      existing.items.push(item);
      if (new Date(item.created_at) > new Date(existing.createdAt)) {
        existing.createdAt = item.created_at;
      }
      return;
    }

    groups.set(key, {
      sourceLabel,
      sourceType: item.source_type,
      createdAt: item.created_at,
      items: [item],
    });
  });

  return Array.from(groups.values()).sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
};

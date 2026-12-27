import {
  canonicalizeText,
  createMatcher,
  DEFAULT_LEARNING_LANGUAGE,
  type LearningLanguage,
  type TextOrigin,
} from "@noquitlingo/language-core";

export interface ActiveWordbookSnapshot {
  learningLanguage?: LearningLanguage;
  words: string[];
  phrases: string[];
}

export interface WordbookMatches {
  words: Set<string>;
  phrases: Set<string>;
}

export const canonicalizeWordbookEntry = (value: string) =>
  canonicalizeText(value);

export class WordbookMatcher {
  readonly words: Set<string>;
  readonly phrases: Set<string>;
  readonly matchRanges: ReturnType<typeof createMatcher>;

  constructor(snapshot: ActiveWordbookSnapshot) {
    const key = (value: string) =>
      canonicalizeText(value, snapshot.learningLanguage);
    this.words = new Set(snapshot.words.map(key).filter(Boolean));
    this.phrases = new Set(snapshot.phrases.map(key).filter(Boolean));
    this.matchRanges = createMatcher(this, snapshot.learningLanguage);
  }

  match(text: string): WordbookMatches {
    const words = new Set<string>();
    const phrases = new Set<string>();
    for (const match of this.matchRanges(text)) {
      (match.itemType === "word" ? words : phrases).add(match.canonicalText);
    }
    return { words, phrases };
  }
}

const phraseMatcherCache = new WeakMap<
  Set<string>,
  Map<LearningLanguage, WordbookMatcher>
>();

/** Retain every occurrence until the renderer resolves overlapping decorations. */
export const matchWordbookPhraseRanges = (
  text: string,
  phrases: Set<string>,
  options: TextOrigin = {},
) => {
  if (!phrases.size) return [];
  const language = options.learningLanguage ?? DEFAULT_LEARNING_LANGUAGE;
  let byLanguage = phraseMatcherCache.get(phrases);
  if (!byLanguage) {
    byLanguage = new Map();
    phraseMatcherCache.set(phrases, byLanguage);
  }
  let matcher = byLanguage.get(language);
  if (!matcher) {
    matcher = new WordbookMatcher({
      words: [],
      phrases: [...phrases],
      learningLanguage: language,
    });
    byLanguage.set(language, matcher);
  }
  return matcher.matchRanges(text, options);
};

export const matchWordbookPhrases = (
  text: string,
  phrases: Set<string>,
  options?: TextOrigin,
): Set<string> =>
  new Set(
    matchWordbookPhraseRanges(text, phrases, options).map(
      (hit) => hit.canonicalText,
    ),
  );

export const toCustomWordbookSet = (words?: string[]): Set<string> =>
  new WordbookMatcher({ words: words || [], phrases: [] }).words;

export const extractCustomWordbookHighlights = (
  text: string,
  wordbookSet: Set<string>,
): Set<string> =>
  new WordbookMatcher({ words: [...wordbookSet], phrases: [] }).match(text)
    .words;

export const extractCustomWordbookPhraseHighlights = (
  text: string,
  phrases: string[],
): Set<string> =>
  new WordbookMatcher({ words: [], phrases }).match(text).phrases;

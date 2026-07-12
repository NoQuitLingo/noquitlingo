export interface ActiveWordbookSnapshot {
  words: string[];
  phrases: string[];
}

export interface WordbookMatches {
  words: Set<string>;
  phrases: Set<string>;
}

interface TrieNode {
  children: Map<string, TrieNode>;
  phrase?: string;
}

const TOKEN_PATTERN = /[A-Za-z]+(?:['’\-][A-Za-z]+)*/g;

export const canonicalizeWordbookEntry = (value: string): string =>
  value
    .trim()
    .replace(/[‘’]/g, "'")
    .replace(/\s+/gu, " ")
    .replace(/[A-Z]/g, (letter) => letter.toLowerCase());

const tokenize = (value: string): string[] =>
  (value.match(TOKEN_PATTERN) || []).map(canonicalizeWordbookEntry);

export class WordbookMatcher {
  readonly words: Set<string>;
  readonly phrases: Set<string>;
  private readonly root: TrieNode = { children: new Map() };

  constructor(snapshot: ActiveWordbookSnapshot) {
    this.words = new Set(
      snapshot.words.map(canonicalizeWordbookEntry).filter((entry) => entry.length >= 2),
    );
    this.phrases = new Set(
      snapshot.phrases.map(canonicalizeWordbookEntry).filter((entry) => entry.includes(" ")),
    );
    for (const phrase of this.phrases) {
      let node = this.root;
      for (const token of tokenize(phrase)) {
        let child = node.children.get(token);
        if (!child) {
          child = { children: new Map() };
          node.children.set(token, child);
        }
        node = child;
      }
      node.phrase = phrase;
    }
  }

  match(text: string): WordbookMatches {
    const tokens = tokenize(text);
    const words = new Set<string>();
    const phrases = new Set<string>();
    for (let start = 0; start < tokens.length; start += 1) {
      const token = tokens[start];
      if (this.words.has(token)) words.add(token);
      let node: TrieNode | undefined = this.root;
      for (let index = start; index < tokens.length; index += 1) {
        node = node.children.get(tokens[index]);
        if (!node) break;
        if (node.phrase) phrases.add(node.phrase);
      }
    }
    return { words, phrases };
  }
}

const phraseMatcherCache = new WeakMap<Set<string>, WordbookMatcher>();

export const matchWordbookPhrases = (text: string, phrases: Set<string>): Set<string> => {
  let matcher = phraseMatcherCache.get(phrases);
  if (!matcher) {
    matcher = new WordbookMatcher({ words: [], phrases: [...phrases] });
    phraseMatcherCache.set(phrases, matcher);
  }
  return matcher.match(text).phrases;
};

export const toCustomWordbookSet = (words?: string[]): Set<string> =>
  new WordbookMatcher({ words: words || [], phrases: [] }).words;

export const extractCustomWordbookHighlights = (
  text: string,
  wordbookSet: Set<string>,
): Set<string> => new WordbookMatcher({ words: [...wordbookSet], phrases: [] }).match(text).words;

export const extractCustomWordbookPhraseHighlights = (
  text: string,
  phrases: string[],
): Set<string> => new WordbookMatcher({ words: [], phrases }).match(text).phrases;

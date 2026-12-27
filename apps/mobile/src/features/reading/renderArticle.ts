import {
  normalizePhrase,
  type ArticleDetail,
  type EffectiveHighlightSets,
} from "@noquitlingo/shared";
import type { ReadingLookupItem } from "./lookupItems";

const normalizeLookupText = (value: string): string => {
  const normalizedPhrase = normalizePhrase(value || "");
  if (normalizedPhrase) {
    return normalizedPhrase;
  }
  return value.toLowerCase().trim().replace(/\s+/g, " ");
};

export const buildReadingRenderArticle = (
  article?: ArticleDetail | null,
  lookupItems: ReadingLookupItem[] = [],
  suppressedLookupTexts: Set<string> = new Set<string>(),
  globalHighlightSets?: EffectiveHighlightSets,
): ArticleDetail | undefined => {
  if (!article) {
    return undefined;
  }

  const suppressed = new Set(
    Array.from(suppressedLookupTexts).map((item) => normalizeLookupText(item)),
  );
  globalHighlightSets?.masteredWordSet.forEach((item) =>
    suppressed.add(normalizeLookupText(item)),
  );
  globalHighlightSets?.masteredPhraseSet.forEach((item) =>
    suppressed.add(normalizeLookupText(item)),
  );
  const studyHighlightSet: Record<string, boolean> = {
    ...(article.studyHighlightSet || {}),
  };
  const studyWordSet = new Set(article.studyWordSet || []);
  const studyPhraseSet = new Set(article.studyPhraseSet || []);
  let changed = false;

  Object.keys(studyHighlightSet).forEach((key) => {
    if (suppressed.has(normalizeLookupText(key))) {
      delete studyHighlightSet[key];
      changed = true;
    }
  });

  Array.from(studyWordSet).forEach((word) => {
    if (suppressed.has(normalizeLookupText(word))) {
      studyWordSet.delete(word);
      changed = true;
    }
  });

  Array.from(studyPhraseSet).forEach((phrase) => {
    if (suppressed.has(normalizeLookupText(phrase))) {
      studyPhraseSet.delete(phrase);
      changed = true;
    }
  });

  globalHighlightSets?.studyWordSet.forEach((word) => {
    const normalized = normalizeLookupText(word);
    if (!normalized || suppressed.has(normalized)) return;
    if (!studyHighlightSet[normalized]) {
      studyHighlightSet[normalized] = true;
      changed = true;
    }
    if (!studyWordSet.has(normalized)) {
      studyWordSet.add(normalized);
      changed = true;
    }
  });
  globalHighlightSets?.studyPhraseSet.forEach((phrase) => {
    const normalized = normalizeLookupText(phrase);
    if (!normalized || suppressed.has(normalized)) return;
    if (!studyHighlightSet[normalized]) {
      studyHighlightSet[normalized] = true;
      changed = true;
    }
    if (!studyPhraseSet.has(normalized)) {
      studyPhraseSet.add(normalized);
      changed = true;
    }
  });

  lookupItems.forEach((item) => {
    const normalized = normalizeLookupText(item.text);
    if (!normalized || suppressed.has(normalized)) {
      return;
    }

    if (!studyHighlightSet[normalized]) {
      studyHighlightSet[normalized] = true;
      changed = true;
    }
    if (normalized.includes(" ")) {
      if (!studyPhraseSet.has(normalized)) {
        studyPhraseSet.add(normalized);
        changed = true;
      }
      return;
    }

    if (!studyWordSet.has(normalized)) {
      studyWordSet.add(normalized);
      changed = true;
    }
  });

  if (!changed) {
    return article;
  }

  return {
    ...article,
    studyHighlightSet,
    studyWordSet,
    studyPhraseSet,
  };
};

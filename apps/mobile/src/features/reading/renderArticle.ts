import { normalizePhrase, type ArticleDetail } from "@lumoralingo/shared";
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
): ArticleDetail | undefined => {
  if (!article) {
    return undefined;
  }

  const suppressed = new Set(
    Array.from(suppressedLookupTexts).map((item) => normalizeLookupText(item)),
  );
  const studyHighlightSet: Record<string, boolean> = {
    ...(article.studyHighlightSet || {}),
  };
  const studyWordSet = new Set(article.studyWordSet || []);
  const studyPhraseSet = new Set(article.studyPhraseSet || []);

  Object.keys(studyHighlightSet).forEach((key) => {
    if (suppressed.has(normalizeLookupText(key))) {
      delete studyHighlightSet[key];
    }
  });

  Array.from(studyWordSet).forEach((word) => {
    if (suppressed.has(normalizeLookupText(word))) {
      studyWordSet.delete(word);
    }
  });

  Array.from(studyPhraseSet).forEach((phrase) => {
    if (suppressed.has(normalizeLookupText(phrase))) {
      studyPhraseSet.delete(phrase);
    }
  });

  lookupItems.forEach((item) => {
    const normalized = normalizeLookupText(item.text);
    if (!normalized || suppressed.has(normalized)) {
      return;
    }

    studyHighlightSet[normalized] = true;
    if (normalized.includes(" ")) {
      studyPhraseSet.add(normalized);
      return;
    }

    studyWordSet.add(normalized);
  });

  return {
    ...article,
    studyHighlightSet,
    studyWordSet,
    studyPhraseSet,
  };
};

import {
  DEFAULT_LEARNING_LANGUAGE,
  type LearningLanguage,
} from "@lumoralingo/language-core";
import { useMemo, useState } from "react";

import { useHighlightState } from "../../hooks/useHighlightState";

export function useStudyHighlightSets(
  _sourceType: string | undefined,
  _contentId: string | undefined,
  learningLanguage: LearningLanguage | null = DEFAULT_LEARNING_LANGUAGE,
) {
  const effective = useHighlightState(learningLanguage);
  const [sessionStudyWords, setSessionStudyWords] = useState<Set<string>>(
    new Set(),
  );
  const [sessionStudyPhrases, setSessionStudyPhrases] = useState<Set<string>>(
    new Set(),
  );

  const globalStudyWordSet = useMemo(
    () =>
      learningLanguage
        ? new Set([...effective.studyWordSet, ...sessionStudyWords])
        : new Set<string>(),
    [learningLanguage, effective.studyWordSet, sessionStudyWords],
  );
  const globalStudyPhraseSet = useMemo(
    () =>
      learningLanguage
        ? new Set([...effective.studyPhraseSet, ...sessionStudyPhrases])
        : new Set<string>(),
    [learningLanguage, effective.studyPhraseSet, sessionStudyPhrases],
  );

  return {
    globalStudyWordSet,
    globalStudyPhraseSet,
    globalWordbookWordSet: effective.wordbookWordSet,
    globalWordbookPhraseSet: effective.wordbookPhraseSet,
    setGlobalStudyWordSet: setSessionStudyWords,
    setGlobalStudyPhraseSet: setSessionStudyPhrases,
  };
}

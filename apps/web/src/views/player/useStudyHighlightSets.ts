import { useMemo, useState } from "react";

import { useHighlightState } from "../../hooks/useHighlightState";

export function useStudyHighlightSets(
  _sourceType: string | undefined,
  _contentId: string | undefined,
) {
  const effective = useHighlightState();
  const [sessionStudyWords, setSessionStudyWords] = useState<Set<string>>(
    new Set(),
  );
  const [sessionStudyPhrases, setSessionStudyPhrases] = useState<Set<string>>(
    new Set(),
  );

  const globalStudyWordSet = useMemo(
    () => new Set([...effective.studyWordSet, ...sessionStudyWords]),
    [effective.studyWordSet, sessionStudyWords],
  );
  const globalStudyPhraseSet = useMemo(
    () => new Set([...effective.studyPhraseSet, ...sessionStudyPhrases]),
    [effective.studyPhraseSet, sessionStudyPhrases],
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

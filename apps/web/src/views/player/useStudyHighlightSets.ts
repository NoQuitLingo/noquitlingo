import { useEffect, useState } from "react";
import { getUnfamiliarItems } from "../../api/client";

export function useStudyHighlightSets(
  sourceType: string | undefined,
  contentId: string | undefined,
) {
  const [globalStudyWordSet, setGlobalStudyWordSet] = useState<Set<string>>(
    new Set(),
  );
  const [globalStudyPhraseSet, setGlobalStudyPhraseSet] = useState<Set<string>>(
    new Set(),
  );

  useEffect(() => {
    let cancelled = false;

    void getUnfamiliarItems("all", "recent", 500, 0)
      .then((response) => {
        if (cancelled) return;
        const nextWords = new Set<string>();
        const nextPhrases = new Set<string>();

        (response.items || []).forEach((item) => {
          const normalized = (item.text || "").toLowerCase().trim();
          if (!normalized) return;
          if (item.item_type === "phrase" || normalized.includes(" ")) {
            nextPhrases.add(normalized);
            return;
          }
          nextWords.add(normalized);
        });

        setGlobalStudyWordSet(nextWords);
        setGlobalStudyPhraseSet(nextPhrases);
      })
      .catch((fetchError) => {
        if (cancelled) return;
        console.error(
          "[UnifiedPlayer] Failed to load global highlights:",
          fetchError,
        );
        setGlobalStudyWordSet(new Set());
        setGlobalStudyPhraseSet(new Set());
      });

    return () => {
      cancelled = true;
    };
  }, [sourceType, contentId]);

  return {
    globalStudyWordSet,
    globalStudyPhraseSet,
    setGlobalStudyWordSet,
    setGlobalStudyPhraseSet,
  };
}

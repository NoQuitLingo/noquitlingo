import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { authService } from "@lumoralingo/api";

import type { EffectiveHighlightSets } from "../utils/highlightState";
import {
  DEFAULT_LEARNING_LANGUAGE,
  canonicalizeText,
  identifyLexicalItem,
  isLearningLanguage,
  type LearningLanguage,
} from "@lumoralingo/language-core";

type ReviewAction = "add" | "mark-known";

// A handled failure or a retired write returns false. A rejected write is
// reported by the button's platform notice host.
export type LookupReviewAction = (
  term: string,
) => void | boolean | Promise<void | boolean>;

function isLearning(
  term: string,
  highlights: EffectiveHighlightSets,
  language: LearningLanguage,
) {
  const { canonicalText: canonical, itemType } = identifyLexicalItem(
    term,
    language,
  );
  const phrase = itemType === "phrase";
  const mastered = phrase
    ? highlights.masteredPhraseSet
    : highlights.masteredWordSet;
  const unfamiliar = phrase
    ? highlights.studyPhraseSet
    : highlights.studyWordSet;
  const wordbook = phrase
    ? highlights.wordbookPhraseSet
    : highlights.wordbookWordSet;

  // Match the extension: effective unfamiliar and wordbook terms are learning;
  // explicit mastery wins over either. This isn't a due-review schedule read.
  return (
    !mastered.has(canonical) &&
    (unfamiliar.has(canonical) || wordbook.has(canonical))
  );
}

/** Mount per lookup lifetime so a settled write cannot advance another term. */
export function useLookupReviewToggle({
  term,
  highlights,
  learningLanguage = highlights.learningLanguage ?? DEFAULT_LEARNING_LANGUAGE,
  onAddToReview,
  onMarkAsKnown,
  markKnownOnly = false,
  onError,
}: {
  term: string;
  highlights: EffectiveHighlightSets;
  learningLanguage?: LearningLanguage | null;
  onAddToReview: LookupReviewAction;
  onMarkAsKnown: LookupReviewAction;
  /** Review can retire a term, but never enrolls one from assistance. */
  markKnownOnly?: boolean;
  onError: (error: unknown, action: ReviewAction) => void;
}) {
  const [lastWrite, setLastWrite] = useState<{
    learning: boolean;
    binding: object;
    isCurrent: () => boolean;
  } | null>(null);
  const [pending, setPending] = useState<object | null>(null);
  const binding = useMemo(
    () => ({ learningLanguage, term }),
    [learningLanguage, term],
  );
  const admitted =
    isLearningLanguage(learningLanguage) &&
    !!canonicalizeText(term, learningLanguage) &&
    (!highlights.learningLanguage ||
      highlights.learningLanguage === learningLanguage);
  const inFlight = useRef(false);
  const mounted = useRef<object | null>(null);
  useLayoutEffect(() => {
    inFlight.current = false;
    mounted.current = binding;
    return () => {
      mounted.current = null;
    };
  }, [binding]);

  // While this lookup stays open, show the last confirmed action, not a
  // highlight snapshot that may still reflect an earlier press. A new lookup
  // starts from the current projection again.
  const learning =
    markKnownOnly ||
    (lastWrite?.binding === binding && lastWrite.isCurrent()
      ? lastWrite.learning
      : admitted && isLearning(term, highlights, learningLanguage));
  const action: ReviewAction = learning ? "mark-known" : "add";

  const press = async () => {
    if (!admitted || mounted.current !== binding || inFlight.current) return;
    inFlight.current = true;
    setPending(binding);
    const current = authService.captureLocalAdmissionGuard();
    try {
      const accepted = await (learning ? onMarkAsKnown : onAddToReview)(term);
      if (accepted !== false && mounted.current === binding && current()) {
        setLastWrite({ binding, learning: !learning, isCurrent: current });
      }
    } catch (error) {
      if (mounted.current === binding && current()) onError(error, action);
    } finally {
      if (mounted.current === binding) {
        inFlight.current = false;
        setPending(null);
      }
    }
  };

  return { action, pending: pending === binding, press, disabled: !admitted };
}

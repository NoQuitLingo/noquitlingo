import { useLayoutEffect, useRef, useState } from "react";
import { authService } from "@lumoralingo/api";

import type { EffectiveHighlightSets } from "../utils/highlightState";
import { canonicalizeLexicalText } from "../utils/lexicalIdentity";

type ReviewAction = "add" | "mark-known";

// A handled failure or a retired write returns false. A rejected write is
// reported by the button's platform notice host.
export type LookupReviewAction = (
  term: string,
) => void | boolean | Promise<void | boolean>;

function isLearning(term: string, highlights: EffectiveHighlightSets) {
  const canonical = canonicalizeLexicalText(term);
  const phrase = canonical.includes(" ");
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
  onAddToReview,
  onMarkAsKnown,
  markKnownOnly = false,
  onError,
}: {
  term: string;
  highlights: EffectiveHighlightSets;
  onAddToReview: LookupReviewAction;
  onMarkAsKnown: LookupReviewAction;
  /** Review can retire a term, but never enrolls one from assistance. */
  markKnownOnly?: boolean;
  onError: (error: unknown, action: ReviewAction) => void;
}) {
  const [lastWrite, setLastWrite] = useState<{
    learning: boolean;
    isCurrent: () => boolean;
  } | null>(null);
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // While this lookup stays open, show the last confirmed action, not a
  // highlight snapshot that may still reflect an earlier press. A new lookup
  // starts from the current projection again.
  const learning =
    markKnownOnly ||
    (lastWrite?.isCurrent()
      ? lastWrite.learning
      : isLearning(term, highlights));
  const action: ReviewAction = learning ? "mark-known" : "add";

  const press = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    const current = authService.captureLocalAdmissionGuard();
    try {
      const accepted = await (learning ? onMarkAsKnown : onAddToReview)(term);
      if (accepted !== false && mounted.current && current()) {
        setLastWrite({ learning: !learning, isCurrent: current });
      }
    } catch (error) {
      if (mounted.current && current()) onError(error, action);
    } finally {
      inFlight.current = false;
      if (mounted.current) setPending(false);
    }
  };

  return { action, pending, press };
}

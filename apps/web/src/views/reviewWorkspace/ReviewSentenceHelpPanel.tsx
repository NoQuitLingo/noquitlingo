import { useEffect } from "react";
import {
  useReviewSentenceHelp,
  type ReviewSentenceHelpTarget,
} from "@lumoralingo/shared";
import {
  createWebContextualLookupStreamClient,
  createWebFollowUpStreamClient,
} from "../../contextualLookup/webContextualLookupStreamClient";
import { authFetch } from "../../api/auth";
import WordInspector from "../../components/reading/WordInspector";
import { useGlobalState } from "../../context/GlobalContext";

const followUpClient = createWebContextualLookupStreamClient();
const explanationClient = createWebFollowUpStreamClient<
  Record<string, unknown>
>((payload, signal) =>
  authFetch("/api/sentence-study/simplify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  }),
);

export function ReviewSentenceHelpPanel({
  target,
  beforeReveal,
  onHelpExposure,
  reviewTargetKind,
  onClose,
}: Pick<
  Parameters<typeof useReviewSentenceHelp>[0],
  "beforeReveal" | "onHelpExposure" | "reviewTargetKind"
> & {
  target: ReviewSentenceHelpTarget;
  onClose: () => void;
}) {
  const {
    state: { settings },
  } = useGlobalState();
  const help = useReviewSentenceHelp({
    target,
    beforeReveal,
    onHelpExposure,
    reviewTargetKind,
    explanationClient,
    followUpClient,
    learningLanguage: settings.learningLanguage,
    explanationLocale: settings.explanationLocale,
  });
  useEffect(() => {
    const retire = () => {
      if (document.hidden) onClose();
    };
    document.addEventListener("visibilitychange", retire);
    return () => document.removeEventListener("visibilitychange", retire);
  }, [onClose]);
  return (
    <WordInspector
      sentence={target.text}
      sentenceHelp={help}
      onClose={onClose}
    />
  );
}

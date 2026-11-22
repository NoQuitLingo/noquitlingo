import { useCallback, useEffect, useMemo } from "react";
import { AppState } from "react-native";
import { useFocusEffect } from "expo-router";
import { useSettingsStore } from "@lumoralingo/store";
import {
  DEFAULT_EXPLANATION_LOCALE,
  useReviewSentenceHelp,
  type ReviewSentenceHelpTarget,
} from "@lumoralingo/shared";
import { DictionaryModal } from "../../components/DictionaryModal";
import {
  createMobileContextualLookupStreamClient,
  createMobileFollowUpStreamClient,
} from "../../contextualLookup/mobileContextualLookupStreamClient";
import { useAiFeaturePermission } from "../ai-consent/useAiPermissions";

const explanationClient = createMobileFollowUpStreamClient<
  Record<string, unknown>
>("/api/sentence-study/simplify");

export function MobileReviewSentenceHelpPanel({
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
  const learningLanguage = useSettingsStore((s) => s.learningLanguage);
  const explanationLocale = useSettingsStore(
    (s) => s.explanationLocale ?? DEFAULT_EXPLANATION_LOCALE,
  );
  const { allowed, canUse } = useAiFeaturePermission("phrase");
  const followUpClient = useMemo(
    () =>
      allowed
        ? createMobileContextualLookupStreamClient({ canUse })
        : undefined,
    [allowed, canUse],
  );
  const help = useReviewSentenceHelp({
    target,
    beforeReveal,
    onHelpExposure,
    reviewTargetKind,
    explanationClient,
    followUpClient,
    learningLanguage,
    explanationLocale,
  });
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") onClose();
    });
    return () => subscription.remove();
  }, [onClose]);
  useFocusEffect(useCallback(() => () => onClose(), [onClose]));
  return (
    <DictionaryModal
      visible
      sentence={target.text}
      sentenceHelp={help}
      onClose={onClose}
    />
  );
}

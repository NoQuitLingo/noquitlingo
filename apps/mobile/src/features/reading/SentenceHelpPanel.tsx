import { useCallback, useEffect, useMemo } from "react";
import { AppState } from "react-native";
import { useFocusEffect } from "expo-router";
import { useSettingsStore } from "@lumoralingo/store";
import {
  DEFAULT_EXPLANATION_LOCALE,
  useSentenceHelp,
  type SentenceHelpSelection,
  type SentenceHelpTarget,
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

type PanelOptions = SentenceHelpSelection & { onClose: () => void };

export function useMobileSentenceHelp({ onClose, ...selection }: PanelOptions) {
  const learningLanguage = useSettingsStore((s) => s.learningLanguage);
  const explanationLocale = useSettingsStore(
    (s) => s.explanationLocale ?? DEFAULT_EXPLANATION_LOCALE,
  );
  const generationPermission = useAiFeaturePermission(
    "phrase",
    Boolean(selection.target),
  );
  const { allowed, canUse } = generationPermission;
  const followUpClient = useMemo(
    () =>
      allowed
        ? createMobileContextualLookupStreamClient({ canUse })
        : undefined,
    [allowed, canUse],
  );
  const help = useSentenceHelp({
    ...selection,
    generationPermission,
    explanationClient,
    followUpClient,
    learningLanguage,
    explanationLocale,
  });
  const open = Boolean(selection.target);
  useEffect(() => {
    if (!open) return;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") onClose();
    });
    return () => subscription.remove();
  }, [onClose, open]);
  useFocusEffect(
    useCallback(() => {
      if (open) return () => onClose();
    }, [onClose, open]),
  );
  return help;
}

export function MobileSentenceHelpPanel(
  props: PanelOptions & { target: SentenceHelpTarget },
) {
  const help = useMobileSentenceHelp(props);
  return (
    <DictionaryModal
      visible
      sentence={props.target.text}
      sentenceHelp={help}
      onClose={props.onClose}
    />
  );
}

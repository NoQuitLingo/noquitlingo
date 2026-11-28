import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { showNativeNotice } from "../../components/ui/nativeNotice";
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
  return { ...help, generationAllowed: allowed };
}

export function MobileSentenceStudyHelpPanel({
  sentence,
  help,
  isCurrent,
  onClose,
}: {
  sentence: string;
  help: ReturnType<typeof useMobileSentenceHelp>;
  isCurrent: () => boolean;
  onClose: () => void;
}) {
  const [presented, setPresented] = useState(false);
  const notifiedError = useRef<unknown>(null);
  const { error } = help;
  const permissionRequired =
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ai.consent.required";
  const hasExplanation = Boolean(help.explanation.trim());

  // Check saved explanations before showing a cache-only sheet. A sheet that's
  // already open stays in place during normal retries and mode changes.
  const visible =
    (!permissionRequired || hasExplanation) &&
    (presented || help.generationAllowed || hasExplanation || Boolean(error));
  if (visible && !presented) setPresented(true);

  useEffect(() => {
    if (!permissionRequired || notifiedError.current === error || !isCurrent())
      return;
    notifiedError.current = error;
    if (!hasExplanation) onClose();
    showNativeNotice({
      message: { id: "settings:aiConsent.phrase.enableNotice" },
      showIcon: false,
      dedupeKey: "sentence-study-phrase-permission",
    });
  }, [error, hasExplanation, isCurrent, onClose, permissionRequired]);

  if (!visible) return null;
  return (
    <DictionaryModal
      visible
      sentence={sentence}
      sentenceHelp={permissionRequired ? { ...help, error: null } : help}
      onClose={onClose}
    />
  );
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

import { useEffect, useRef } from "react";
import {
  useSentenceHelp,
  type SentenceHelpSelection,
  type SentenceHelpTarget,
} from "@lumoralingo/shared";
import {
  createWebContextualLookupStreamClient,
  createWebFollowUpStreamClient,
} from "../../contextualLookup/webContextualLookupStreamClient";
import { authFetch } from "../../api/auth";
import WordInspector from "./WordInspector";
import { useGlobalState } from "../../context/GlobalContext";
import { useAiFeaturePermission } from "../../hooks/useAiPermissions";
import { useOptionalToast } from "../ui/Toast";
import { useI18n } from "@lumoralingo/i18n/react";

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

type PanelOptions = SentenceHelpSelection & { onClose: () => void };

export function useWebSentenceHelp({ onClose, ...selection }: PanelOptions) {
  const {
    state: { settings },
  } = useGlobalState();
  const permission = useAiFeaturePermission(
    "phrase",
    Boolean(selection.target),
  );
  const help = useSentenceHelp({
    ...selection,
    generationPermission: permission,
    explanationClient,
    followUpClient: permission.allowed ? followUpClient : undefined,
    learningLanguage: settings.learningLanguage,
    explanationLocale: settings.explanationLocale,
  });
  const { t } = useI18n();
  const toast = useOptionalToast();
  const open = Boolean(selection.target);
  const { error } = help;
  const needsPermission =
    selection.sceneKind === "sentence_study" &&
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ai.consent.required";
  const hideForPermission = needsPermission && !help.explanation.trim();
  const notified = useRef<unknown>(null);
  const isCurrent = selection.isCurrent;
  useEffect(() => {
    if (!open || !needsPermission) {
      notified.current = null;
      return;
    }
    if (notified.current === error || isCurrent?.() === false) return;
    notified.current = error;
    toast?.addToast(t("settings:aiConsent.phrase.enableNotice"), "info");
    if (hideForPermission) onClose();
  }, [
    error,
    hideForPermission,
    isCurrent,
    needsPermission,
    onClose,
    open,
    t,
    toast,
  ]);

  useEffect(() => {
    if (!open) return;
    const retire = () => {
      if (document.hidden) onClose();
    };
    document.addEventListener("visibilitychange", retire);
    retire();
    return () => document.removeEventListener("visibilitychange", retire);
  }, [onClose, open]);
  return { ...help, error: needsPermission ? null : error, hideForPermission };
}

export function SentenceHelpPanel(
  props: PanelOptions & { target: SentenceHelpTarget },
) {
  const help = useWebSentenceHelp(props);
  if (help.hideForPermission) return null;
  return (
    <WordInspector
      sentence={props.target.text}
      sentenceHelp={help}
      onClose={props.onClose}
    />
  );
}

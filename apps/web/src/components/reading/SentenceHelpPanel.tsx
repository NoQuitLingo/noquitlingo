import { useEffect } from "react";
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
  const open = Boolean(selection.target);
  useEffect(() => {
    if (!open) return;
    const retire = () => {
      if (document.hidden) onClose();
    };
    document.addEventListener("visibilitychange", retire);
    retire();
    return () => document.removeEventListener("visibilitychange", retire);
  }, [onClose, open]);
  return help;
}

export function SentenceHelpPanel(
  props: PanelOptions & { target: SentenceHelpTarget },
) {
  const help = useWebSentenceHelp(props);
  return (
    <WordInspector
      sentence={props.target.text}
      sentenceHelp={help}
      onClose={props.onClose}
    />
  );
}

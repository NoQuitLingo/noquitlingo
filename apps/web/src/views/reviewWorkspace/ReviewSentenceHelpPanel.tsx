import { useEffect } from "react";
import { X, Loader2 } from "lucide-react";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  useReviewSentenceHelp,
  type ReviewSentenceHelpTarget,
  type ExplanationLocale,
} from "@lumoralingo/shared";
import {
  createWebContextualLookupStreamClient,
  createWebFollowUpStreamClient,
} from "../../contextualLookup/webContextualLookupStreamClient";
import { authFetch } from "../../api/auth";
import {
  ContextualLookupComposer,
  ContextualLookupConversation,
} from "../../components/reading/ContextualLookupConversation";
import { StreamingMarkdown } from "../../components/reading/StreamingMarkdown";
import { useGlobalState } from "../../context/GlobalContext";
import { browseButton } from "./ReviewBrowseParts";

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
}: {
  target: ReviewSentenceHelpTarget;
  beforeReveal: () => Promise<boolean>;
  onHelpExposure?: Parameters<
    typeof useReviewSentenceHelp
  >[0]["onHelpExposure"];
  reviewTargetKind?: Parameters<
    typeof useReviewSentenceHelp
  >[0]["reviewTargetKind"];
  onClose: () => void;
}) {
  const { t } = useI18n();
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
    explanationLocale: settings.explanationLocale as ExplanationLocale,
  });
  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    const retire = () => {
      if (document.hidden) onClose();
    };
    window.addEventListener("keydown", close, true);
    document.addEventListener("visibilitychange", retire);
    return () => {
      window.removeEventListener("keydown", close, true);
      document.removeEventListener("visibilitychange", retire);
    };
  }, [onClose]);
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-end bg-surface-inverse/25 md:items-stretch"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={t("learning:reviewWorkspace.help")}
        className="flex max-h-[85dvh] w-full flex-col rounded-t-2xl border border-border-default bg-surface-card shadow-xl md:max-h-none md:w-[460px] md:rounded-none"
      >
        <header className="flex items-center justify-between border-b border-border-default p-4">
          <h2 className="font-semibold">
            {t("learning:reviewWorkspace.help")}
          </h2>
          <button onClick={onClose} aria-label={t("common:actions.close")}>
            <X className="h-5 w-5" />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <blockquote
            dir="auto"
            className="m-4 border-s-2 border-action-primary-bg ps-3 font-serif text-base leading-7"
          >
            {target.text}
          </blockquote>
          <div className="flex flex-wrap gap-2 px-4">
            {([1, 2, 3, 4] as const).map((stage) => (
              <button
                key={stage}
                disabled={help.gating}
                aria-pressed={help.stage === stage}
                className={`${browseButton} px-3 ${help.stage === stage ? "bg-action-primary-bg/10 text-action-primary-bg" : "bg-surface-canvas"}`}
                onClick={() => void help.requestStage(stage)}
              >
                {t(`learning:reviewWorkspace.stage${stage}`)}
              </button>
            ))}
          </div>
          <div className="p-4 text-sm leading-7">
            <StreamingMarkdown
              isStreaming={help.loading}
              revealKey={`${target.key}:${help.stage}`}
            >
              {help.results[help.stage] ?? ""}
            </StreamingMarkdown>
            {help.loading || help.gating ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : null}
            {help.error ? (
              <div role="alert" className="text-status-error-fg">
                <p>{t("learning:sentenceAssistance.errors.message")}</p>
                <button
                  onClick={() =>
                    void (help.unclearError
                      ? help.reportStillUnclear()
                      : help.requestStage(help.stage))
                  }
                  className={browseButton}
                >
                  {t("common:actions.retry")}
                </button>
              </div>
            ) : null}
          </div>
          {reviewTargetKind ? (
            <div className="px-4 pb-3">
              <button
                type="button"
                data-testid="review-target-still-unclear"
                aria-pressed={help.reportedUnclear}
                disabled={
                  help.reportedUnclear || !help.conversation.data.canSubmit
                }
                onClick={() => void help.reportStillUnclear()}
                className={`${browseButton} !h-11 w-full disabled:opacity-100 ${help.reportedUnclear ? "bg-action-primary-bg text-text-inverse" : "bg-surface-canvas text-text-secondary"}`}
              >
                {t("learning:sentenceReview.stillUnclear")}
              </button>
            </div>
          ) : null}
          <ContextualLookupConversation conversation={help.conversation} />
        </div>
        <ContextualLookupComposer
          conversation={help.conversation}
          sessionKey={target.key}
        />
      </section>
    </div>
  );
}

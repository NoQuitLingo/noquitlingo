import { useMemo } from "react";
import { createPortal } from "react-dom";
import { Check, Loader2, Pause, Play, Scissors, X } from "lucide-react";
import {
  authService,
  lexicalMasteryApi,
  podcastApi,
  type PodcastRecentQuestionRequest,
} from "@noquitlingo/api";
import { lexicalFields } from "@noquitlingo/language-core";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  buildRecentPodcastLookup,
  recentPodcastLanguage,
  getActionFailureFeedback,
  recentPodcastWords,
  useRecentPodcastClipSave,
  useRecentPodcastQuestions,
  type PodcastRecentTranscription,
} from "@noquitlingo/shared";
import { useGlobalState } from "../../context/GlobalContext";
import { useAiFeaturePermission } from "../../hooks/useAiPermissions";
import { useHighlightState } from "../../hooks/useHighlightState";
import { useWordExplainer } from "../../hooks/useWordExplainer";
import { useModalFocus } from "../../hooks/useModalFocus";
import { createWebFollowUpStreamClient } from "../../contextualLookup/webContextualLookupStreamClient";
import WordInspector from "../reading/WordInspector";
import {
  ContextualLookupComposer,
  ContextualLookupConversation,
} from "../reading/ContextualLookupConversation";
import { saveRecentPodcastClip } from "../../utils/podcastClipUploadQueue";
import { useRecentClipReplay } from "./useRecentClipReplay";
import { useOptionalToast } from "../ui/Toast";

export function PodcastRecentClipPanel({
  controller,
  title,
  onClose = controller.clear,
  lesson = false,
}: {
  lesson?: boolean;
  controller: PodcastRecentTranscription;
  title: string;
  onClose?: () => void;
}) {
  const { t, formatMessage } = useI18n();
  const {
    state: { settings },
  } = useGlobalState();
  const toast = useOptionalToast();
  const segment = controller.state.segment ?? null;
  const { contentLanguage, learningLanguage } = recentPodcastLanguage(segment);
  const highlights = useHighlightState(lesson ? null : learningLanguage);
  const transcript = segment?.transcript ?? "";
  const words = useMemo(
    () => recentPodcastWords(transcript, highlights),
    [transcript, highlights],
  );
  const { allowed, confirm: confirmPhrase } = useAiFeaturePermission(
    "phrase",
    Boolean(!lesson && segment && learningLanguage),
  );
  const phraseAllowed = !lesson && allowed && Boolean(learningLanguage);
  const save = useRecentPodcastClipSave(segment, saveRecentPodcastClip);
  const replay = useRecentClipReplay(save.replay, segment?.replayAudio);
  const client = useMemo(
    () =>
      createWebFollowUpStreamClient<PodcastRecentQuestionRequest>(
        (request, signal) =>
          podcastApi.streamRecentFollowUp(
            segment?.episodeId ?? 0,
            request,
            signal,
          ),
        confirmPhrase,
      ),
    [confirmPhrase, segment?.episodeId],
  );
  const conversation = useRecentPodcastQuestions({
    segment: phraseAllowed ? segment : null,
    client,
    learningLanguage,
    explanationLocale: settings.explanationLocale,
  });
  const dictionary = useWordExplainer({
    contentLanguage,
    learningLanguage: learningLanguage ?? undefined,
    contentRevision: segment?.captureId,
    lookupPolicy: lesson ? "local-only" : undefined,
  });
  const panelRef = useModalFocus<HTMLDivElement>({
    open: true,
    onClose: controller.clear,
    focusContainerOnOpen: true,
  });
  const lookup = (
    word: string,
    offset = segment?.transcript.indexOf(word) ?? 0,
  ) => {
    if (!segment || !learningLanguage) return;
    replay.pause();
    dictionary.openLookup(
      buildRecentPodcastLookup(segment, word, Math.max(0, offset), title),
    );
  };
  const markKnown = async (word: string) => {
    const current = authService.captureLocalAdmissionGuard();
    try {
      if (!learningLanguage) return false;
      await lexicalMasteryApi.set({
        ...lexicalFields(word, learningLanguage),
        text: word,
        mastered: true,
      });
      if (!current()) return false;
      dictionary.recordLookupInteraction({
        type: "vocabulary_mastery_changed",
        mastered: true,
      });
      return true;
    } catch (error) {
      if (current())
        toast?.addToast(
          formatMessage(getActionFailureFeedback(error).messageDescriptor),
          "warning",
        );
      return false;
    }
  };
  const status = controller.state.status;
  const message = controller.state.message
    ? formatMessage(controller.state.message)
    : status === "loading"
      ? t("player:recentTranscription.loading")
      : status === "notReady"
        ? t("player:recentTranscription.notReady")
        : status === "empty"
          ? t("player:recentTranscription.empty")
          : t("player:recentTranscription.unavailable");
  return createPortal(
    <>
      <div
        className="fixed inset-0 z-[80] bg-[color:var(--color-overlay-strong)] opacity-50"
        aria-hidden="true"
        onClick={controller.clear}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={t("player:actions.clip")}
        tabIndex={-1}
        data-podcast-recent-clip-panel="true"
        className="fixed bottom-0 end-0 z-[80] flex max-h-[85dvh] w-full max-w-[100vw] flex-col overflow-hidden rounded-t-2xl border border-border bg-surface-card shadow-xl outline-none lg:bottom-4 lg:top-[calc(var(--noquitlingo-titlebar-height,0px)+0.75rem)] lg:max-h-none lg:w-72 lg:max-w-[90vw] lg:rounded-s-2xl lg:rounded-tr-none lg:border-e-0"
      >
        <div className="flex shrink-0 items-center gap-1 border-b border-border p-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-xs font-semibold text-text-primary">
              {t("player:actions.clip")}
            </h2>
            <p className="text-xs text-text-secondary">
              {t("player:recentTranscription.title")}
            </p>
          </div>
          {!lesson && (
            <button
              type="button"
              data-testid="podcast-recent-clip-save"
              disabled={
                !save.prepared ||
                !replay.ready ||
                save.status === "saving" ||
                save.status === "saved"
              }
              onClick={() => void save.save()}
              className="flex min-h-9 items-center gap-1 rounded-lg bg-surface-raised px-2 text-xs font-semibold text-text-primary disabled:opacity-40"
            >
              {save.status === "saving" ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : save.status === "saved" ? (
                <Check className="h-4 w-4" />
              ) : (
                <Scissors className="h-4 w-4" />
              )}
              {t(
                save.status === "saved"
                  ? "player:recentTranscription.saved"
                  : "player:recentTranscription.saveClip",
              )}
            </button>
          )}
          <button
            type="button"
            aria-label={t("common:actions.close")}
            onClick={onClose}
            className="flex h-9 w-8 items-center justify-center rounded-lg text-text-muted hover:bg-surface-raisedHover"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div
          className="custom-scrollbar min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-3"
          data-testid="podcast-recent-clip-scroll"
        >
          {!segment ? (
            <div className="flex flex-col items-center gap-4 py-6 text-sm text-text-secondary">
              {status === "loading" ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : null}
              <p role="status">{message}</p>
              {controller.available && status !== "loading" ? (
                <button
                  type="button"
                  onClick={() => void controller.transcribe()}
                  className="rounded-lg border border-border px-3 py-2 text-text-primary"
                >
                  {t("common:actions.retry")}
                </button>
              ) : null}
            </div>
          ) : (
            <>
              <button
                type="button"
                data-testid="podcast-recent-clip-replay"
                disabled={!replay.ready}
                onClick={replay.toggle}
                className="flex min-h-10 items-center gap-2 text-sm text-text-primary disabled:opacity-40"
              >
                {replay.playing ? (
                  <Pause className="h-4 w-4" />
                ) : (
                  <Play className="h-4 w-4" />
                )}
                {t(
                  replay.playing
                    ? "player:actions.pauseAudio"
                    : "player:actions.replay",
                )}
              </button>
              {replay.failed ? (
                <p role="alert" className="text-sm text-status-error-fg">
                  {t("player:recentTranscription.unavailable")}
                </p>
              ) : null}
              <p
                dir="ltr"
                className="whitespace-pre-wrap text-base leading-8 text-text-primary"
                data-testid="podcast-recent-clip-transcript"
              >
                {words.map((token) =>
                  !lesson && token.isWord && learningLanguage ? (
                    <button
                      key={token.offset}
                      type="button"
                      onClick={() => lookup(token.text, token.offset)}
                      data-lexical-highlight={
                        token.highlight ? "true" : undefined
                      }
                      className={`inline rounded-sm text-start focus-visible:outline focus-visible:outline-2 ${
                        token.highlight === "study"
                          ? "study-highlight-warm text-text-primary"
                          : token.highlight === "wordbook"
                            ? "border-b-[1.5px] border-dotted border-action-primary-bg/70 bg-action-primary-bg/5 text-text-primary"
                            : "hover:bg-action-primary-bg/10 hover:text-action-primary-bg"
                      }`}
                    >
                      {token.text}
                    </button>
                  ) : (
                    token.text
                  ),
                )}
              </p>
              {save.status === "pending" || save.status === "error" ? (
                <p role="status" className="text-sm text-text-secondary">
                  {t(
                    save.status === "pending"
                      ? "player:recentTranscription.pending"
                      : "player:recentTranscription.saveFailed",
                  )}
                </p>
              ) : null}
              {phraseAllowed ? (
                <ContextualLookupConversation conversation={conversation} />
              ) : null}
            </>
          )}
        </div>
        {segment && phraseAllowed ? (
          <ContextualLookupComposer
            conversation={conversation}
            sessionKey={segment.captureId}
            placeholder={t("player:recentTranscription.askPlaceholder")}
          />
        ) : null}
      </div>
      <WordInspector
        selectedWord={dictionary.selectedWord}
        inspectorData={dictionary.inspectorData}
        isInspecting={dictionary.isInspecting}
        onClose={dictionary.closeInspector}
        onRetryDictionary={dictionary.retryDictionary}
        contextExplanation={dictionary.contextExplanation ?? undefined}
        isExplaining={dictionary.isExplaining}
        currentStyle={dictionary.explainStyle}
        onExplainStyle={dictionary.changeExplainStyle}
        onMarkAsKnown={markKnown}
        onAddToReview={dictionary.addToReview}
        onLookupInteraction={dictionary.recordLookupInteraction}
        onLookupTerm={(term) => lookup(term)}
        currentSentenceContext={dictionary.currentSentenceContext}
        contextualLookupSessionKey={dictionary.contextualLookupSession?.key}
        conversation={
          dictionary.contextualLookupSession
            ? dictionary.conversation
            : undefined
        }
      />
    </>,
    document.body,
  );
}

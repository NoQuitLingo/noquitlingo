import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { useNavigate } from "react-router-dom";
import { isUsageErrorCode } from "@lumoralingo/api";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  useActiveLearning,
  useLearningAttempt,
} from "../telemetry/useActiveLearning";

import {
  buildReviewObservationAnalyticsEvent,
  resolveReviewSourceType,
  useCollocationLoader,
  useReviewQueue,
  type ExplanationLocale,
  type LookupOrigin,
  type ReviewQueueObservation,
} from "@lumoralingo/shared";
import { useWordExplainer } from "../hooks/useWordExplainer";
import { useReviewActivityTracker } from "../hooks/useReviewActivityTracker";
import WordInspector from "../components/reading/WordInspector";
import { filterCollocationsByLevel } from "../components/content/shared/collocationDifficulty";
import { useToast } from "../components/ui";
import AppTopNav from "../components/layout/AppTopNav";
import { useGlobalState } from "../context/GlobalContext";
import { usePodcast } from "../context/PodcastContext";
import { navigateBackOr } from "../utils/navigation";
import { trackEvent } from "../utils/analyticsTracker";
import { ReviewQueueSurface } from "./ReviewQueueSurface";
import { TtsPlaybackSession } from "../utils/ttsAudio";
import { useActivitySource } from "../utils/currentActivity";
import {
  createFocusedSentenceActivityContribution,
  recordReviewObservationActivity,
  reviewActivity,
} from "@lumoralingo/shared/current-activity";
import { getActivityPlatform } from "../currentActivity/platform";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../utils/actionFailureReporting";

const ReviewQueue = () => {
  const navigate = useNavigate();
  const { formatMessage, t } = useI18n();
  const { addToast } = useToast();
  const {
    state: { settings },
  } = useGlobalState() as {
    state: {
      settings: {
        autoPronounce?: boolean;
        collocationDisplayLevel?: "basic" | "core" | "full";
        learningLanguage: string;
        explanationLocale: ExplanationLocale;
      };
    };
  };
  const { currentEpisode } = usePodcast() as { currentEpisode: unknown | null };

  const completeOptionalReviewRef = useRef<
    ((identity: unknown) => void) | null
  >(null);
  const onReviewObservation = useCallback(
    (observation: ReviewQueueObservation) => {
      recordReviewObservationActivity(observation, "web:sentence-review");
      if (observation.type === "session_completed")
        completeOptionalReviewRef.current?.(observation.reviewSessionId);

      const analyticsEvent = buildReviewObservationAnalyticsEvent(
        observation,
        "web",
      );
      if (analyticsEvent) trackEvent(analyticsEvent);
    },
    [],
  );

  const {
    queue,
    loading,
    queueError,
    currentItem,
    currentIndex,
    isSubmitting,
    isRandomMode,
    reviewSessionId,
    selectedAction,
    submissionError,
    advanceError,
    refreshQueue,
    startRandomReview,
    handleAnswer,
    handleNext,
    ensureForgotBeforeAnswerHelp,
    showContext,
    contextData,
    loadingContext,
    toggleContext,
    showHelpPanel,
    helpContent,
    helpStage,
    completedHelpStage,
    isLoadingHelp,
    handleForgot,
    handleHelpResponse,
    handleSkipHelp,
    retryHelp,
    recordAudioPlayed,
    recordSessionExit,
  } = useReviewQueue({
    onObservation: onReviewObservation,
    learningLanguage: settings.learningLanguage,
    explanationLocale: settings.explanationLocale,
    onHelpFailure: (error) => {
      const feedback = resolveWebActionFailure(
        error,
        {
          messageDescriptor: describeMessage(
            "learning:sentenceStudy.errors.explanationUnavailableMessage",
          ),
        },
        { operation: "sentence_review.help.generate" },
      );
      addToast(formatMessage(feedback.messageDescriptor), "warning");
    },
  });
  const completeOptionalReview = useLearningAttempt(
    "review",
    reviewSessionId,
    Boolean(reviewSessionId),
  );
  useLayoutEffect(() => {
    completeOptionalReviewRef.current = completeOptionalReview;
    return () => {
      completeOptionalReviewRef.current = null;
    };
  }, [completeOptionalReview]);
  useActiveLearning(
    !loading && !queueError && Boolean(currentItem),
    reviewSessionId,
    "review",
  );
  const reviewActivityItem = useMemo(
    () =>
      currentItem
        ? {
            reviewKind: "sentence" as const,
            reviewItemId: String(currentItem.id),
            reviewMode: isRandomMode ? ("random" as const) : ("due" as const),
            sourceType: resolveReviewSourceType(
              currentItem.source_id,
              currentItem.source_type,
            ),
            sourceId: currentItem.source_id,
            reviewSessionId,
          }
        : null,
    [currentItem, isRandomMode, reviewSessionId],
  );
  const { recordInteraction: recordReviewInteraction } =
    useReviewActivityTracker({ item: reviewActivityItem });

  const { getCollocations, loadCollocations } = useCollocationLoader({
    prefetchAhead: 3,
  });
  const {
    selectedWord: inspectedWord,
    inspectorData,
    isInspecting,
    retryDictionary,
    contextExplanation: wordExplanation,
    isExplaining: isExplainingWord,
    explainStyle,
    contextualLookupSession,
    conversation,
    openLookup,
    closeInspector,
    changeExplainStyle,
    generatedImage,
    isGeneratingImage,
    imagePrompt,
    generateImage,
    recordLookupInteraction,
  } = useWordExplainer();
  const ttsSessionRef = useRef(new TtsPlaybackSession());

  useEffect(() => {
    const html = document.documentElement;
    const previousHtmlOverflow = html.style.overflow;
    const previousHtmlOverscroll = html.style.overscrollBehavior;
    const previousBodyOverflow = document.body.style.overflow;
    const previousBodyOverscroll = document.body.style.overscrollBehavior;

    html.style.overflow = "hidden";
    html.style.overscrollBehavior = "none";
    document.body.style.overflow = "hidden";
    document.body.style.overscrollBehavior = "none";

    return () => {
      html.style.overflow = previousHtmlOverflow;
      html.style.overscrollBehavior = previousHtmlOverscroll;
      document.body.style.overflow = previousBodyOverflow;
      document.body.style.overscrollBehavior = previousBodyOverscroll;
    };
  }, []);

  useEffect(() => {
    if (!submissionError) return;
    const feedback = resolveWebActionFailure(
      submissionError,
      {
        titleDescriptor: describeMessage(
          "learning:sentenceReview.errors.answerNotSavedTitle",
        ),
        messageDescriptor: describeMessage(
          "learning:sentenceReview.errors.answerNotSavedMessage",
        ),
      },
      { operation: "sentence_review.answer.save" },
    );
    addToast(formatMessage(feedback.messageDescriptor), "error");
  }, [addToast, formatMessage, submissionError]);

  const handleBack = useCallback(() => {
    recordSessionExit();
    navigateBackOr(navigate);
  }, [navigate, recordSessionExit]);

  const automaticAudio = useMemo(() => ({ denied: false }), [reviewSessionId]);
  const playAudio = useCallback(
    (
      text: string,
      target: "sentence" | "lookup_term" = "sentence",
      trigger: "explicit" | "auto" = "explicit",
    ) => {
      if (!text || (trigger === "auto" && automaticAudio.denied)) return;
      void ttsSessionRef
        .current!.play(text)
        .then(() => recordAudioPlayed(target, trigger))
        .catch((error) => {
          if (error instanceof Error && error.name === "AbortError") return;
          if (isUsageErrorCode((error as { code?: unknown })?.code))
            automaticAudio.denied = true;
          if (error instanceof Error && error.name === "NotAllowedError") {
            if (trigger === "explicit") {
              addToast(
                t("learning:sentenceReview.errors.audioBlocked"),
                "warning",
              );
            }
            return;
          }
          if (trigger === "auto") {
            reportWebActionFailure(error, {
              operation: "sentence_review.audio.auto_play",
              severity: "warning",
            });
            return;
          }
          const feedback = resolveWebActionFailure(
            error,
            {
              titleDescriptor: describeMessage(
                "learning:sentenceReview.errors.audioUnavailableTitle",
              ),
              messageDescriptor: describeMessage(
                "learning:sentenceReview.errors.audioUnavailableMessage",
              ),
            },
            { operation: "sentence_review.audio.play" },
          );
          addToast(formatMessage(feedback.messageDescriptor), "error");
        });
    },
    [addToast, formatMessage, recordAudioPlayed, t, automaticAudio],
  );

  // Only a review session, sentence, or preference change should start playback;
  // translated feedback and observation callbacks must still use the latest render.
  const autoPlaySentence = useEffectEvent((text: string) => {
    playAudio(text, "sentence", "auto");
  });
  useEffect(() => {
    if (
      reviewSessionId &&
      settings.autoPronounce &&
      currentItem?.sentence_text
    ) {
      autoPlaySentence(currentItem.sentence_text);
    }
  }, [
    reviewSessionId,
    currentItem?.id,
    currentItem?.sentence_text,
    settings.autoPronounce,
  ]);

  useEffect(() => {
    const session = ttsSessionRef.current;
    return () => {
      session.stop();
    };
  }, []);

  const filteredCollocations = filterCollocationsByLevel(
    getCollocations(currentItem?.sentence_text || "") || [],
    settings.collocationDisplayLevel || "core",
  ).map((item) => ({
    reasoning: item.reasoning,
    text: item.text,
    key_word: item.key_word || "",
    start_word_idx: item.start_word_idx,
    end_word_idx: item.end_word_idx,
    difficulty: item.difficulty,
    confidence: item.confidence,
  }));

  useEffect(() => {
    if (!currentItem?.sentence_text) return;
    const sentences = [
      currentItem.sentence_text,
      contextData?.previous_sentence,
      contextData?.target_sentence,
      contextData?.next_sentence,
    ].filter((value): value is string => Boolean(value?.trim()));
    if (sentences.length > 0) void loadCollocations(sentences);
  }, [currentItem?.sentence_text, contextData, loadCollocations]);

  const handleWordClick = useCallback(
    async (word: string, sentence: string, lookupOrigin?: LookupOrigin) => {
      if (!word || !currentItem) return;
      const persisted = await ensureForgotBeforeAnswerHelp("lookup");
      if (!persisted) return;
      const resourceId = currentItem.source_id || String(currentItem.id);
      reviewActivity.lookupOpened({
        sourceId: "web:sentence-review",
        resource: {
          type: "review_set",
          id: resourceId,
        },
        reviewItemId: currentItem.id,
        sentence,
        term: word,
      });
      openLookup({
        text: word,
        sentence,
        sceneKind: "review",
        source: {
          sourceType: "review",
          resourceId,
          sourceId: `review:${currentItem.id}`,
          sourceTitle: currentItem.source_title || null,
          chapterTitle: currentItem.chapter_title || null,
        },
        location: { sentenceIndex: 0 },
        contextWindow: [{ text: sentence, index: 0 }],
        lookupOrigin,
      });
    },
    [currentItem, ensureForgotBeforeAnswerHelp, openLookup],
  );

  const reviewActivityTitle = t("learning:sentenceReview.title");
  const reviewActivityContribution = useMemo(
    () =>
      currentItem?.sentence_text
        ? createFocusedSentenceActivityContribution({
            id: "web:sentence-review",
            platform: getActivityPlatform(),
            kind: "review",
            title: reviewActivityTitle,
            priority: 50,
            resource: {
              type: "review_set",
              id: currentItem.source_id || String(currentItem.id),
              sourceId: String(currentItem.id),
            },
            sentences: [{ index: 0, text: currentItem.sentence_text }],
            currentSentenceIndex: 0,
            session: {
              id: reviewSessionId,
              current: currentIndex + 1,
              total: queue.length,
              mode: isRandomMode ? "random" : "due",
            },
            review: {
              phase: showHelpPanel
                ? "assistance"
                : selectedAction
                  ? "answered"
                  : "answering",
              selectedAction: selectedAction || undefined,
              contextVisible: showContext,
            },
            help: {
              active: showHelpPanel,
              stage: helpStage || undefined,
              loading: isLoadingHelp,
            },
            selectedLookup: inspectedWord
              ? {
                  term: inspectedWord,
                  sentenceIndex: 0,
                  sentenceText: currentItem.sentence_text,
                  sourceId: currentItem.source_id,
                }
              : undefined,
          })
        : null,
    [
      currentIndex,
      currentItem,
      helpStage,
      inspectedWord,
      isLoadingHelp,
      isRandomMode,
      reviewActivityTitle,
      queue.length,
      reviewSessionId,
      selectedAction,
      showContext,
      showHelpPanel,
    ],
  );

  useActivitySource(
    "web:sentence-review",
    reviewActivityContribution
      ? {
          contribution: reviewActivityContribution,
          role: "primary",
          attention: "focused",
          signature: `${currentItem?.id || ""}:${currentIndex}:${queue.length}:${isRandomMode ? "random" : "due"}:${inspectedWord || ""}:${showHelpPanel}:${helpStage || ""}:${isLoadingHelp}:${showContext}:${isSubmitting}:${selectedAction || ""}`,
        }
      : null,
  );

  return (
    <>
      <ReviewQueueSurface
        currentItem={currentItem}
        currentIndex={currentIndex}
        queueLength={queue.length}
        loading={loading}
        queueLoadFailed={Boolean(queueError)}
        hasCurrentEpisode={!!currentEpisode}
        topNavSlot={<AppTopNav activeTab="review" />}
        collocations={filteredCollocations}
        contextData={contextData}
        showContext={showContext}
        loadingContext={loadingContext}
        showHelpPanel={showHelpPanel}
        helpStage={helpStage}
        completedHelpStage={completedHelpStage}
        helpContent={helpContent}
        explanationDirection={
          settings.explanationLocale === "ar-SA" ? "rtl" : "ltr"
        }
        isLoadingHelp={isLoadingHelp}
        isSubmitting={isSubmitting}
        selectedAction={selectedAction}
        advanceError={advanceError}
        onBack={handleBack}
        onPlayAudio={playAudio}
        onToggleContext={toggleContext}
        onRefreshQueue={refreshQueue}
        onStartRandomReview={startRandomReview}
        onWordClick={handleWordClick}
        onForgot={handleForgot}
        onAction={handleAnswer}
        onNext={handleNext}
        onHelpResponse={handleHelpResponse}
        onRetryHelp={retryHelp}
        onSkipHelp={handleSkipHelp}
      />

      {inspectedWord ? (
        <WordInspector
          selectedWord={inspectedWord}
          inspectorData={inspectorData}
          isInspecting={isInspecting}
          onRetryDictionary={retryDictionary}
          onClose={closeInspector}
          autoPronounce={settings.autoPronounce}
          onPronunciationStarted={(_text, trigger) =>
            recordAudioPlayed("lookup_term", trigger)
          }
          onLookupInteraction={recordLookupInteraction}
          onUserActivity={recordReviewInteraction}
          onMarkAsKnown={() => {}}
          showVocabularyActions={false}
          onLookupTerm={(term, origin) =>
            void handleWordClick(term, currentItem?.sentence_text ?? "", origin)
          }
          currentSentenceContext={currentItem?.sentence_text ?? ""}
          contextExplanation={wordExplanation}
          isExplaining={isExplainingWord}
          onExplainStyle={changeExplainStyle as unknown as () => void}
          currentStyle={explainStyle}
          generatedImage={generatedImage}
          isGeneratingImage={isGeneratingImage}
          canGenerateImage={!!imagePrompt}
          onGenerateImage={generateImage}
          contextualLookupSessionKey={contextualLookupSession?.key}
          conversation={contextualLookupSession ? conversation : undefined}
        />
      ) : null}
    </>
  );
};

export default ReviewQueue;

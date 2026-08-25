import { useCallback, useEffect, useMemo, useRef } from "react";
import { useNavigate } from "react-router-dom";

import {
  buildReviewObservationAnalyticsEvent,
  createFocusedSentenceLearningContextSurface,
  projectReviewObservationToContextEvent,
  reviewContext,
  resolveReviewSourceType,
  useCollocationLoader,
  useReviewQueue,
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
import { ReviewWorkspaceHeader } from "./reviewWorkspace/ReviewWorkspaceHeader";
import { TtsPlaybackSession } from "../utils/ttsAudio";
import {
  emitLearningContextEvent,
  useLearningContextSource,
} from "../utils/learningContext";
import { getLearningContextPlatform } from "../learningContext/platform";

const ReviewQueue = () => {
  const navigate = useNavigate();
  const { addToast } = useToast();
  const {
    state: { settings },
  } = useGlobalState() as {
    state: {
      settings: {
        autoPronounce?: boolean;
        collocationDisplayLevel?: "basic" | "core" | "full";
      };
    };
  };
  const { currentEpisode } = usePodcast() as { currentEpisode: unknown | null };

  const onReviewObservation = useCallback(
    (observation: ReviewQueueObservation) => {
      const contextEvent = projectReviewObservationToContextEvent({
        observation,
        sourceId: "web:sentence-review",
      });
      if (contextEvent) emitLearningContextEvent(contextEvent);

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
    currentItem,
    currentIndex,
    isSubmitting,
    isRandomMode,
    reviewSessionId,
    selectedAction,
    submissionError,
    refreshQueue,
    startRandomReview,
    handleAction,
    handleNext,
    ensureForgotBeforeAnswerHelp,
    showContext,
    contextData,
    loadingContext,
    toggleContext,
    showHelpPanel,
    helpContent,
    helpStage,
    isLoadingHelp,
    handleForgot,
    handleHelpResponse,
    handleSkipHelp,
    retryHelp,
    recordAudioPlayed,
    recordSessionExit,
  } = useReviewQueue({ onObservation: onReviewObservation });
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
    contextExplanation: wordExplanation,
    isExplaining: isExplainingWord,
    isPhrase,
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
    if (submissionError) addToast("操作失败，请重试", "error");
  }, [addToast, submissionError]);

  const handleBack = useCallback(() => {
    recordSessionExit();
    navigateBackOr(navigate);
  }, [navigate, recordSessionExit]);

  const playAudio = useCallback(
    (
      text: string,
      target: "sentence" | "lookup_term" = "sentence",
      trigger: "explicit" | "auto" = "explicit",
    ) => {
      if (!text) return;
      void ttsSessionRef
        .current!.play(text)
        .then(() => recordAudioPlayed(target, trigger))
        .catch((error) => {
          if (
            error instanceof Error &&
            (error.name === "NotAllowedError" || error.name === "AbortError")
          )
            return;
          console.error("Failed to play Sentence Review audio:", error);
        });
    },
    [recordAudioPlayed],
  );

  useEffect(() => {
    if (settings.autoPronounce && currentItem?.sentence_text) {
      playAudio(currentItem.sentence_text, "sentence", "auto");
    }
  }, [
    currentItem?.id,
    currentItem?.sentence_text,
    playAudio,
    settings.autoPronounce,
  ]);

  useEffect(() => {
    return () => {
      ttsSessionRef.current?.stop();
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
      if (settings.autoPronounce) playAudio(word, "lookup_term", "auto");
      const resourceId = currentItem.source_id || String(currentItem.id);
      emitLearningContextEvent(
        reviewContext.events.lookup({
          sourceId: "web:sentence-review",
          resource: {
            type: "review_set",
            id: resourceId,
          },
          reviewItemId: currentItem.id,
          sentence,
          term: word,
        }),
      );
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
    [
      currentItem,
      ensureForgotBeforeAnswerHelp,
      openLookup,
      playAudio,
      settings.autoPronounce,
    ],
  );

  const reviewLearningContextSurface = useMemo(
    () =>
      currentItem?.sentence_text
        ? createFocusedSentenceLearningContextSurface({
            id: "web:sentence-review",
            platform: getLearningContextPlatform(),
            kind: "review",
            title: "Sentence Review",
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
      queue.length,
      reviewSessionId,
      selectedAction,
      showContext,
      showHelpPanel,
    ],
  );

  useLearningContextSource(
    "web:sentence-review",
    reviewLearningContextSurface
      ? {
          surface: reviewLearningContextSurface,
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
        hasCurrentEpisode={!!currentEpisode}
        topNavSlot={
          <>
            <AppTopNav activeTab="review" />
            <ReviewWorkspaceHeader
              activeMode="sentence"
              className="border-b border-border bg-surface-canvas/80 px-4 py-3 backdrop-blur-xl"
            />
          </>
        }
        collocations={filteredCollocations}
        contextData={contextData}
        showContext={showContext}
        loadingContext={loadingContext}
        showHelpPanel={showHelpPanel}
        helpStage={helpStage}
        helpContent={helpContent}
        isLoadingHelp={isLoadingHelp}
        isSubmitting={isSubmitting}
        selectedAction={selectedAction}
        onBack={handleBack}
        onPlayAudio={playAudio}
        onToggleContext={toggleContext}
        onRefreshQueue={refreshQueue}
        onStartRandomReview={startRandomReview}
        onWordClick={handleWordClick}
        onForgot={handleForgot}
        onAction={handleAction}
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
          onClose={closeInspector}
          onPlayAudio={(text) => playAudio(text, "lookup_term", "explicit")}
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
          isPhrase={isPhrase}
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

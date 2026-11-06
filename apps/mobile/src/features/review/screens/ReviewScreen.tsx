import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  useActiveLearning,
  useLearningAttempt,
} from "../../../telemetry/useActiveLearning";
import { View, Text, ActivityIndicator } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useSettingsStore } from "@lumoralingo/store";
import { isUsageErrorCode } from "@lumoralingo/api";
import { useFocusEffect, useRouter } from "expo-router";
import {
  useRef,
  useEffect,
  useLayoutEffect,
  useCallback,
  useMemo,
  useState,
} from "react";
import { TtsPlaybackSession } from "../../../utils/ttsAudio";
import { mobileRoutes } from "../../../navigation/routes";
import { DictionaryModal } from "../../../components/DictionaryModal";
import { showNativeNotice } from "../../../components/ui/nativeNotice";
import {
  filterCollocationsByLevel,
  getActionFailureFeedback,
  useCollocationLoader,
  type LookupOrigin,
  type ReviewQueueObservation,
} from "@lumoralingo/shared";
import { createFocusedSentenceActivityContribution } from "@lumoralingo/shared/current-activity";
import { useWordExplainer } from "../../../hooks/useWordExplainer";
import { useMobileReviewQueue } from "../hooks/useMobileReviewQueue";
import { useFocusedActivitySource } from "../../../currentActivity/useFocusedActivitySource";
import {
  SentenceReviewActions,
  SentenceReviewCard,
  SentenceReviewEmptyState,
} from "../components/SentenceReviewParts";
import { SentenceReviewHeader } from "../components/SentenceReviewHeader";
import { useMobileTheme } from "../../../theme/mobileThemeContext";

export default function ReviewScreen() {
  const { surfaces, colors, nativeWindFallbacks } = useMobileTheme();
  const { t, locale } = useI18n();
  const router = useRouter();
  const [isScreenFocused, setIsScreenFocused] = useState(false);
  const completeOptionalReviewRef = useRef<
    ((identity: unknown) => void) | null
  >(null);
  const onOptionalReviewObservation = useCallback(
    (observation: ReviewQueueObservation) => {
      if (observation.type === "session_completed")
        completeOptionalReviewRef.current?.(observation.reviewSessionId);
    },
    [],
  );
  useFocusEffect(
    useCallback(() => {
      setIsScreenFocused(true);
      return () => setIsScreenFocused(false);
    }, []),
  );
  const {
    queue,
    loading,
    queueError,
    currentItem,
    currentIndex,
    isRandomMode,
    reviewSessionId,
    handleAnswer,
    handleNext,
    selectedAction,
    submissionError,
    advanceError,
    ensureForgotBeforeAnswerHelp,
    refreshQueue,
    startRandomReview,
    isSubmitting,
    showContext,
    toggleContext,
    contextData,
    loadingContext,
    contextError,
    showHelpPanel,
    helpContent,
    helpStage,
    completedHelpStage,
    isLoadingHelp,
    handleForgot,
    handleHelpResponse,
    handleSkipHelp,
    recordReviewInteraction,
    recordAudioPlayed,
    recordSessionExit,
  } = useMobileReviewQueue({
    activityEnabled: isScreenFocused,
    onObservation: onOptionalReviewObservation,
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
  const recordActiveLearning = useActiveLearning(
    isScreenFocused && !loading && !queueError && Boolean(currentItem),
    reviewSessionId,
    "review",
  );

  const {
    selectedWord,
    inspectorData,
    isInspecting,
    retryDictionary,
    isExplaining,
    contextExplanation,
    explanationStore,
    currentSentenceContext,
    explainStyle,
    generatedImage,
    isGeneratingImage,
    imagePrompt,
    contextualLookupSession,
    conversation,
    openLookup,
    closeInspector,
    changeExplainStyle,
    generateImage,
    recordLookupInteraction,
  } = useWordExplainer();
  const reviewActivityContribution = useMemo(
    () =>
      currentItem?.sentence_text
        ? createFocusedSentenceActivityContribution({
            id: "mobile:sentence-review",
            platform: "mobile",
            kind: "review",
            title: t("learning:sentenceReview.title"),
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
            selectedLookup: selectedWord
              ? {
                  term: selectedWord,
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
      isLoadingHelp,
      isRandomMode,
      queue.length,
      reviewSessionId,
      selectedAction,
      selectedWord,
      showContext,
      showHelpPanel,
      locale,
      t,
    ],
  );

  useFocusedActivitySource(
    "mobile:sentence-review",
    reviewActivityContribution
      ? {
          contribution: reviewActivityContribution,
          role: "primary",
          attention: "focused",
          signature: `${currentItem?.id || ""}:${currentIndex}:${queue.length}:${isRandomMode ? "random" : "due"}:${selectedWord || ""}:${showHelpPanel}:${helpStage}:${isLoadingHelp}:${showContext}:${selectedAction || ""}`,
        }
      : null,
  );

  // Settings
  const { autoPronounce, collocationDisplayLevel, explanationLocale } =
    useSettingsStore();
  const { getCollocations, loadCollocations } = useCollocationLoader({
    prefetchAhead: 1,
  });
  const currentCollocations = useMemo(
    () =>
      filterCollocationsByLevel(
        getCollocations(currentItem?.sentence_text || "") || [],
        collocationDisplayLevel || "core",
      ),
    [collocationDisplayLevel, currentItem?.sentence_text, getCollocations],
  );

  useEffect(() => {
    if (!currentItem?.sentence_text) return;
    void loadCollocations([currentItem.sentence_text]);
  }, [currentItem?.sentence_text, loadCollocations]);

  const backToReviewHub = useCallback(() => {
    recordSessionExit();
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace(mobileRoutes.tabReview({ tab: "sentence" }) as never);
  }, [recordSessionExit, router]);

  // Audio Logic
  const ttsSessionRef = useRef<TtsPlaybackSession | null>(null);
  if (!ttsSessionRef.current) {
    ttsSessionRef.current = new TtsPlaybackSession();
  }

  const automaticAudio = useMemo(() => ({ denied: false }), [reviewSessionId]);
  const playAudio = useCallback(
    async (
      text: string,
      target: "sentence" | "lookup_term" = "sentence",
      trigger: "explicit" | "auto" = "explicit",
    ) => {
      if (trigger === "auto" && automaticAudio.denied) return;
      try {
        await ttsSessionRef.current!.play(text);
        recordAudioPlayed(target, trigger);
      } catch (e) {
        if (e instanceof Error && e.name === "AbortError") return;
        if (isUsageErrorCode((e as { code?: unknown })?.code))
          automaticAudio.denied = true;
        if (trigger === "explicit") {
          showNativeNotice({
            message: getActionFailureFeedback(e, {
              messageDescriptor: describeMessage(
                "learning:sentenceReview.errors.audio",
              ),
            }).messageDescriptor,
            tone: "warning",
            dedupeKey: "sentence-review-audio-failed",
          });
        }
      }
    },
    [recordAudioPlayed, automaticAudio],
  );

  const openReviewLookup = useCallback(
    async (word: string, sentence: string, lookupOrigin?: LookupOrigin) => {
      if (!currentItem) return;
      const persisted = await ensureForgotBeforeAnswerHelp("lookup");
      if (!persisted) return;
      const resourceId = currentItem.source_id || String(currentItem.id);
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

  const handleDictionaryMarkAsKnown = useCallback((_word: string) => {}, []);
  const handleDictionaryAddToReview = useCallback((_word: string) => {}, []);

  // Auto-pronounce on card change
  useEffect(() => {
    if (autoPronounce && currentItem?.sentence_text) {
      playAudio(currentItem.sentence_text, "sentence", "auto");
    }
  }, [currentItem?.id, autoPronounce, playAudio]);

  useEffect(() => {
    return () => {
      void ttsSessionRef.current?.stop();
    };
  }, []);

  if (loading) {
    return (
      <SafeAreaView
        edges={["top", "left", "right", "bottom"]}
        className="flex-1 bg-surface-canvas"
        style={surfaces.page}
      >
        <SentenceReviewHeader
          currentIndex={0}
          queueLength={0}
          onBack={backToReviewHub}
        />
        <View
          className="flex-1 items-center justify-center gap-4"
          accessibilityLiveRegion="polite"
        >
          <ActivityIndicator color={colors.text.secondary} />
          <Text className="text-sm text-text-secondary">
            {t("learning:sentenceReview.loadingQueue")}
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  if (queue.length === 0) {
    return (
      <SafeAreaView
        edges={["top", "left", "right", "bottom"]}
        className="flex-1 bg-surface-canvas"
        style={surfaces.page}
      >
        <SentenceReviewEmptyState
          loadFailed={Boolean(queueError)}
          onBack={backToReviewHub}
          onRandomReview={startRandomReview}
          onRefresh={refreshQueue}
        />
      </SafeAreaView>
    );
  }

  if (!currentItem) return null;

  return (
    <SafeAreaView
      edges={["top", "left", "right", "bottom"]}
      className="flex-1 bg-surface-canvas"
      style={surfaces.page}
      onTouchStart={() => {
        recordActiveLearning();
        recordReviewInteraction();
      }}
    >
      <SentenceReviewHeader
        currentIndex={currentIndex}
        queueLength={queue.length}
        onBack={backToReviewHub}
      />

      <SentenceReviewCard
        currentItem={currentItem}
        showContext={showContext}
        contextData={contextData}
        showHelpPanel={showHelpPanel}
        helpContent={helpContent}
        helpStage={helpStage}
        isLoadingHelp={isLoadingHelp}
        explanationDirection={explanationLocale === "ar-SA" ? "rtl" : "ltr"}
        loadingContext={loadingContext}
        contextError={contextError}
        collocations={currentCollocations}
        onWordClick={openReviewLookup}
        onPlayAudio={playAudio}
        onToggleContext={toggleContext}
        onRefresh={refreshQueue}
      />

      {submissionError || advanceError ? (
        <View
          className="mx-4 mt-2 rounded-xl border px-4 py-3"
          style={nativeWindFallbacks.dangerSoft}
        >
          <Text className="text-sm text-status-error-fg">
            {t("learning:sentenceReview.errors.action")}
          </Text>
        </View>
      ) : null}

      <SentenceReviewActions
        showHelpPanel={showHelpPanel}
        helpStage={completedHelpStage}
        selectedAction={selectedAction}
        advanceError={advanceError}
        isSubmitting={isSubmitting}
        onForgot={handleForgot}
        onRemembered={() => {
          if (selectedAction === "forgot") return;
          void handleAnswer("remembered");
        }}
        onEasy={() => {
          if (selectedAction === "forgot") return;
          void handleAnswer("easy");
        }}
        onNext={handleNext}
        onHelpResponse={handleHelpResponse}
        onSkipHelp={handleSkipHelp}
      />

      <DictionaryModal
        visible={!!selectedWord}
        onClose={closeInspector}
        inspectorData={inspectorData}
        contextExplanation={contextExplanation}
        explanationStore={explanationStore}
        isInspecting={isInspecting}
        onRetryDictionary={retryDictionary}
        isExplaining={isExplaining}
        selectedWord={selectedWord}
        explainStyle={explainStyle}
        generatedImage={generatedImage}
        isGeneratingImage={isGeneratingImage}
        imagePrompt={imagePrompt}
        onExplainStyle={changeExplainStyle}
        onGenerateImage={generateImage}
        onMarkAsKnown={handleDictionaryMarkAsKnown}
        onAddToReview={handleDictionaryAddToReview}
        showVocabularyActions={false}
        onPronunciationStarted={(_text, trigger) =>
          recordAudioPlayed("lookup_term", trigger)
        }
        onLookupInteraction={recordLookupInteraction}
        onUserActivity={recordReviewInteraction}
        onLookupTerm={(term, origin) =>
          openReviewLookup(term, currentSentenceContext || term, origin)
        }
        currentSentenceContext={currentSentenceContext}
        contextualLookupSessionKey={contextualLookupSession?.key}
        conversation={contextualLookupSession ? conversation : undefined}
      />
    </SafeAreaView>
  );
}

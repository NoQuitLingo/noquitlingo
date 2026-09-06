import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { View, Text, TouchableOpacity, ActivityIndicator } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useSettingsStore } from "@lumoralingo/store";
import { useFocusEffect, useRouter } from "expo-router";
import { Brain } from "lucide-react-native";
import { useRef, useEffect, useCallback, useMemo, useState } from "react";
import { TtsPlaybackSession } from "../../../utils/ttsAudio";
import { mobileRoutes } from "../../../navigation/routes";
import { DictionaryModal } from "../../../components/DictionaryModal";
import { BackArrowIcon } from "../../../components/ui/DirectionalIcons";
import { showNativeNotice } from "../../../components/ui/nativeNotice";
import {
  filterCollocationsByLevel,
  useCollocationLoader,
  type LookupOrigin,
} from "@lumoralingo/shared";
import { createFocusedSentenceActivityContribution } from "@lumoralingo/shared/current-activity";
import { useWordExplainer } from "../../../hooks/useWordExplainer";
import { useMobileReviewQueue } from "../hooks/useMobileReviewQueue";
import { useFocusedActivitySource } from "../../../currentActivity/useFocusedActivitySource";
import {
  SentenceReviewActions,
  SentenceReviewCard,
  SentenceReviewEmptyState,
  sentenceReviewStyles,
} from "../components/SentenceReviewParts";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";

export default function ReviewScreen() {
  const { surfaces, colors, nativeWindFallbacks } = useMobileTheme();
  const { t, formatter, locale } = useI18n();
  const themedSentenceReviewStyles = useThemedStyles(sentenceReviewStyles);
  const router = useRouter();
  const [isScreenFocused, setIsScreenFocused] = useState(false);
  useFocusEffect(
    useCallback(() => {
      setIsScreenFocused(true);
      return () => setIsScreenFocused(false);
    }, []),
  );
  const {
    queue,
    loading,
    currentItem,
    currentIndex,
    stats,
    isRandomMode,
    reviewSessionId,
    handleAction,
    handleNext,
    selectedAction,
    submissionError,
    ensureForgotBeforeAnswerHelp,
    refreshQueue,
    startRandomReview,
    isSubmitting,
    showContext,
    toggleContext,
    contextData,
    loadingContext,
    showHelpPanel,
    helpContent,
    helpStage,
    isLoadingHelp,
    handleForgot,
    handleHelpResponse,
    handleSkipHelp,
    recordReviewInteraction,
    recordAudioPlayed,
    recordSessionExit,
  } = useMobileReviewQueue({ activityEnabled: isScreenFocused });

  const {
    selectedWord,
    inspectorData,
    isInspecting,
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
  const { autoPronounce, collocationDisplayLevel } = useSettingsStore();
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

  const playAudio = useCallback(
    async (
      text: string,
      target: "sentence" | "lookup_term" = "sentence",
      trigger: "explicit" | "auto" = "explicit",
    ) => {
      try {
        await ttsSessionRef.current!.play(text);
        recordAudioPlayed(target, trigger);
      } catch (e) {
        if (e instanceof Error && e.name === "AbortError") return;
        if (trigger === "explicit") {
          showNativeNotice({
            message: describeMessage("learning:sentenceReview.errors.audio"),
            tone: "warning",
            dedupeKey: "sentence-review-audio-failed",
          });
        }
      }
    },
    [recordAudioPlayed],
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
      <View
        className="flex-1 justify-center items-center bg-surface-canvas"
        style={surfaces.page}
      >
        <ActivityIndicator color={colors.text.primary} size="large" />
        <Text className="text-text-muted text-xs font-mono uppercase tracking-widest mt-3">
          {t("learning:sentenceReview.loadingQueue")}
        </Text>
      </View>
    );
  }

  if (queue.length === 0) {
    return (
      <SafeAreaView
        edges={["top", "left", "right"]}
        className="flex-1 bg-surface-canvas"
        style={surfaces.page}
      >
        <SentenceReviewEmptyState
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
      edges={["top", "left", "right"]}
      className="flex-1 bg-surface-canvas"
      style={surfaces.page}
      onTouchStart={recordReviewInteraction}
    >
      {/* Header */}
      <View
        className="flex-row justify-between items-center px-5 py-3 bg-surface-card"
        style={themedSentenceReviewStyles.surfaceStrong}
      >
        <View className="flex-row items-center gap-3">
          <TouchableOpacity
            className="h-10 w-10 rounded-2xl bg-surface-raised border border-border-default items-center justify-center"
            style={nativeWindFallbacks.borderDefault}
            onPress={backToReviewHub}
            accessibilityRole="button"
            accessibilityLabel={t("learning:sentenceReview.backToHub")}
          >
            <BackArrowIcon size={16} color={colors.text.secondary} />
          </TouchableOpacity>
          <View className="flex-row items-center gap-2">
            <Brain size={14} color={colors.text.primary} />
            <View>
              <Text className="text-text-primary text-xs font-bold uppercase tracking-widest">
                {t("learning:sentenceReview.queueTitle")}
              </Text>
              <Text className="text-text-muted text-[10px] uppercase tracking-wide">
                {t("learning:sentenceReview.queueSummary", {
                  current: formatter.formatNumber(currentIndex + 1),
                  total: formatter.formatNumber(queue.length),
                  due: formatter.formatNumber(stats.due_items),
                })}
              </Text>
            </View>
          </View>
        </View>
      </View>

      <SentenceReviewCard
        currentItem={currentItem}
        currentIndex={currentIndex}
        queueLength={queue.length}
        showContext={showContext}
        contextData={contextData}
        showHelpPanel={showHelpPanel}
        helpContent={helpContent}
        helpStage={helpStage}
        isLoadingHelp={isLoadingHelp}
        loadingContext={loadingContext}
        collocations={currentCollocations}
        onWordClick={openReviewLookup}
        onPlayAudio={playAudio}
        onToggleContext={toggleContext}
        onRefresh={refreshQueue}
      />

      {submissionError ? (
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
        helpStage={helpStage}
        selectedAction={selectedAction}
        isSubmitting={isSubmitting}
        onForgot={handleForgot}
        onRemembered={() => {
          if (selectedAction === "forgot") return;
          void handleAction("remembered");
        }}
        onEasy={() => {
          if (selectedAction === "forgot") return;
          void handleAction("easy");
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
        onPlayAudio={(text) => playAudio(text, "lookup_term", "explicit")}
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

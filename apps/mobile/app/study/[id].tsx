import { lexicalFields } from "@noquitlingo/language-core";
import { playMobileHaptic } from "../../src/lib/mobileHaptics";
import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  useLocalSearchParams,
  useRouter,
  usePathname,
  Stack,
} from "expo-router";
import { lexicalMasteryApi } from "@noquitlingo/api";
import { learningContentRevision } from "@noquitlingo/shared/local-data";
import { message as describeMessage, type MessageKey } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  useActiveLearning,
  useLearningAttempt,
} from "../../src/telemetry/useActiveLearning";
import {
  useSentenceStudy,
  useSentenceStudyHelp,
  type SentenceHelpMode,
  type LookupOrigin,
  type SentenceStudyReadyContent,
  type ReadingProgressBinding,
} from "@noquitlingo/shared";
import { SentenceStudyCacheBoundary } from "../../src/features/reading/SentenceStudyCacheBoundary";
import { useReopenContinueBook } from "../../src/features/reading/useReopenContinueBook";
import { SentenceStudyCompletedView } from "../../src/features/reading/SentenceStudyCompletedView";
import {
  buildSentenceStudyObservationAnalyticsEvent,
  createFocusedSentenceActivityContribution,
  recordSentenceStudyObservationActivity,
  sentenceStudyActivity,
  type SentenceStudyObservation,
  type SentenceStudyObservationDetail,
} from "@noquitlingo/shared/current-activity";
import { useSettingsStore } from "@noquitlingo/store";
import { useWordExplainer } from "../../src/hooks/useWordExplainer"; // Use mobile-specific version
import { ChevronLeft, CheckCircle, HelpCircle } from "lucide-react-native";
import {
  ReadingTextContext,
  filterCollocationsByLevel,
} from "@noquitlingo/shared";
import { useEffectiveHighlightSets } from "../../src/lib/activeWordbookSnapshot";
import { NativeSentence } from "../../src/features/reading/native/NativeSentence";
import { DictionaryModal } from "../../src/components/DictionaryModal";
import { CompactHeaderButton } from "../../src/components/ui/CompactHeaderButton";
import { showNativeNotice } from "../../src/components/ui/nativeNotice";
import {
  useState,
  useRef,
  useCallback,
  useEffect,
  useMemo,
  type ComponentProps,
} from "react";
import { trackEvent, trackScreenView } from "../../src/utils/analyticsTracker";
import {
  MobileSentenceStudyHelpPanel,
  useMobileSentenceHelp,
} from "../../src/features/reading/SentenceHelpPanel";
import { mobileRoutes } from "../../src/navigation/routes";
import { useFocusedActivitySource } from "../../src/currentActivity/useFocusedActivitySource";
import { getMobileActionFailureFeedback } from "../../src/utils/mobileActionFailure";
import { useMobileTheme } from "../../src/theme/mobileThemeContext";

const createSentenceStudySessionId = () => {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `sentence-study-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
};

type StudyingViewProps = Pick<
  ComponentProps<typeof NativeSentence>,
  | "collocations"
  | "studyWordSet"
  | "studyPhraseSet"
  | "wordbookPhraseSet"
  | "knownWords"
> & {
  text: string;
  index: number;
  total: number;
  wordbookWordSet: Set<string>;
  onWordClick: (word: string, keyWord?: string) => void;
  onClear: () => void;
  onUnclear: () => void;
};

function StudyingView({
  text,
  index,
  total,
  onWordClick,
  onClear,
  onUnclear,
  collocations,
  wordbookWordSet,
  studyWordSet,
  studyPhraseSet,
  wordbookPhraseSet,
  knownWords,
}: StudyingViewProps) {
  const { nativeWindFallbacks, colors } = useMobileTheme();
  const { t, formatter } = useI18n();
  return (
    <View className="flex-1">
      <View
        className="px-6 py-3 flex-row justify-between items-center border-b"
        style={nativeWindFallbacks.whiteBottomBorder05}
      >
        <Text
          testID="sentence-study-position"
          className="text-xs font-bold text-text-muted uppercase tracking-wider"
        >
          {t("learning:sentenceStudy.studying.sentencePosition", {
            current: formatter.formatNumber(index + 1),
            total: formatter.formatNumber(total),
          })}
        </Text>
        <View className="h-1 flex-1 ms-4 bg-surface-raised rounded-full overflow-hidden">
          <View
            className="h-full bg-action-primary-bg"
            style={{ width: `${(index / Math.max(total, 1)) * 100}%` }}
          />
        </View>
      </View>

      <ScrollView
        className="flex-1"
        contentContainerStyle={{ flexGrow: 1, justifyContent: "center" }}
      >
        <View className="px-6 py-6">
          <View
            className="bg-surface-card p-6 rounded-2xl border border-border-default"
            style={nativeWindFallbacks.borderDefault}
          >
            <NativeSentence
              text={text}
              sentenceIndex={index}
              showHighlights
              highlightSet={wordbookWordSet}
              collocations={collocations}
              studyWordSet={studyWordSet}
              studyPhraseSet={studyPhraseSet}
              wordbookPhraseSet={wordbookPhraseSet}
              knownWords={knownWords}
              onWordPress={(word, _sentence, _index, keyWord) =>
                onWordClick(word, keyWord)
              }
            />
          </View>
        </View>
      </ScrollView>

      <View
        className="border-t border-border-default bg-surface-canvas flex-row gap-3 px-4 pt-4 pb-3"
        style={nativeWindFallbacks.borderTopDefault}
      >
        <TouchableOpacity
          testID="sentence-study-unclear"
          accessibilityRole="button"
          className="flex-1 bg-surface-raised py-4 rounded-xl items-center flex-row justify-center gap-2 px-2"
          onPress={onUnclear}
        >
          <HelpCircle size={20} color={colors.text.primary} />
          <Text className="shrink text-center text-text-primary font-bold uppercase text-sm">
            {t("learning:sentenceStudy.studying.unclear")}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          testID="sentence-study-clear"
          accessibilityRole="button"
          className="flex-1 bg-action-primary-bg py-4 rounded-xl items-center flex-row justify-center gap-2 px-2"
          onPress={onClear}
        >
          <CheckCircle size={20} color={colors.action.primaryFg} />
          <Text className="shrink text-center text-action-primary-fg font-bold uppercase text-sm">
            {t("learning:study.gotIt")}
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const noHelpToReveal = async () => false;

export default function StudyScreen() {
  const { surfaces, nativeWindFallbacks } = useMobileTheme();
  const { t } = useI18n();
  const params = useLocalSearchParams<{ id?: string }>();
  const router = useRouter();
  const pathname = usePathname();

  let sourceId: string | undefined;

  if (params.id && params.id !== "undefined") {
    sourceId = decodeURIComponent(params.id);
  } else {
    const match = pathname.match(/^\/study\/(.+)$/);
    if (match && match[1]) {
      sourceId = decodeURIComponent(match[1]);
    }
  }

  useEffect(() => {
    if (!sourceId) return;
    trackScreenView("sentence_study", { content_id: sourceId });
  }, [sourceId]);

  if (!sourceId) {
    return (
      <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaces.page}>
        <View className="flex-1 justify-center items-center p-6">
          <Text className="text-status-warning-fg text-center mb-4">
            {t("learning:sentenceStudy.errors.missingArticleTitle")}
          </Text>
          <Text className="text-text-muted text-center mb-6">
            {t("learning:sentenceStudy.errors.missingArticleMessage")}
          </Text>
          <TouchableOpacity
            className="bg-action-primary-bg/10 px-6 py-3 rounded-full border border-action-primary-bg/30"
            style={nativeWindFallbacks.primarySoft}
            onPress={() => router.replace(mobileRoutes.tabLibrary() as never)}
          >
            <Text className="text-action-primary-bg font-bold">
              {t("learning:sentenceStudy.actions.goToSources")}
            </Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SentenceStudyCacheBoundary
      sourceId={sourceId}
      onBack={() => {
        if (router.canGoBack()) router.back();
        else router.replace(mobileRoutes.tabLibrary() as never);
      }}
    >
      {(content, binding, onDenied) => (
        <ReadyStudyScreen
          content={content}
          binding={binding}
          onDenied={onDenied}
        />
      )}
    </SentenceStudyCacheBoundary>
  );
}

function ReadyStudyScreen({
  content,
  binding,
  onDenied,
}: {
  content: SentenceStudyReadyContent;
  binding: ReadingProgressBinding;
  onDenied: (status: 401 | 403 | 404) => void;
}) {
  const sourceId = content.core.id;
  const contentRevision = learningContentRevision(content.core);
  const { surfaces, nativeWindFallbacks, colors } = useMobileTheme();
  const { t, formatMessage, locale } = useI18n();
  const router = useRouter();
  const showSentenceStudyFailure = useCallback(
    (
      failure: unknown,
      titleId: MessageKey,
      messageId: MessageKey,
      operation: string,
    ) => {
      const feedback = getMobileActionFailureFeedback(
        failure,
        {
          title: t(titleId),
          message: t(messageId),
          titleDescriptor: describeMessage(titleId),
          messageDescriptor: describeMessage(messageId),
        },
        { operation },
      );
      showNativeNotice({
        tone: "warning",
        message: feedback.messageDescriptor,
      });
    },
    [t],
  );
  const {
    view,
    learningLanguage,
    contentLanguage,
    article,
    progress,
    currentSentence,
    currentIndex,
    totalSentences,
    handleClear,
    recordLookup,
    completion,
    retryCompletion,
    collocations,
    errorDescriptor,
    captureSessionGuard,
    captureItemGuard,
  } = useSentenceStudy(content, { binding, onPermissionDenied: onDenied });
  useReopenContinueBook(
    content.core.source_type === "epub" &&
      view === "STUDYING" &&
      currentSentence &&
      binding.isCurrent()
      ? sourceId
      : undefined,
    "sentence_study",
  );
  const readingText = useMemo(
    () => ({ learningLanguage, revision: content.core.core_revision }),
    [learningLanguage, content.core.core_revision],
  );
  const highlightState = useEffectiveHighlightSets(learningLanguage);
  const [sessionKnownWords, setSessionKnownWords] = useState<Set<string>>(
    new Set(),
  );
  const [sessionLearningWords, setSessionLearningWords] = useState<Set<string>>(
    new Set(),
  );
  const effectiveStudyWordSet = useMemo(() => {
    const next = new Set(highlightState.studyWordSet);
    sessionLearningWords.forEach((word) => next.add(word));
    sessionKnownWords.forEach((word) => next.delete(word));
    return next;
  }, [highlightState.studyWordSet, sessionKnownWords, sessionLearningWords]);
  const effectiveKnownWords = useMemo(() => {
    const next = new Set([
      ...highlightState.masteredWordSet,
      ...highlightState.masteredPhraseSet,
      ...sessionKnownWords,
    ]);
    sessionLearningWords.forEach((word) => next.delete(word));
    return next;
  }, [
    highlightState.masteredPhraseSet,
    highlightState.masteredWordSet,
    sessionKnownWords,
    sessionLearningWords,
  ]);

  const collocationDisplayLevel = useSettingsStore(
    (state) => state.collocationDisplayLevel,
  );

  const filteredCollocations = useMemo(() => {
    return filterCollocationsByLevel(
      collocations || [],
      collocationDisplayLevel,
    );
  }, [collocations, collocationDisplayLevel]);

  // Use mobile-specific word explainer
  const explainer = useWordExplainer({ contentRevision, contentLanguage });
  const sentenceStudySentences = useMemo(() => {
    if (Array.isArray(article?.blocks)) {
      return article.blocks.flatMap((block: any) =>
        block?.type === "paragraph" && Array.isArray(block.sentences)
          ? block.sentences
          : [],
      );
    }
    return Array.isArray(article?.sentences)
      ? article.sentences.map((sentence: any) =>
          typeof sentence === "string" ? sentence : sentence?.text || "",
        )
      : [];
  }, [article?.blocks, article?.sentences]);
  const studyHelp = useSentenceStudyHelp(learningLanguage);
  const studySessionIdRef = useRef(createSentenceStudySessionId());
  const completeOptionalStudy = useLearningAttempt(
    "study",
    studySessionIdRef.current,
  );
  const recordActiveLearning = useActiveLearning(
    view === "STUDYING" && Boolean(currentSentence),
    studySessionIdRef.current,
    "study",
  );
  const studyObservationSequenceRef = useRef(0);
  const startedStudySessionRef = useRef(false);
  const completedStudySessionRef = useRef(false);
  const exitedStudySessionRef = useRef(false);
  const publishSentenceStudyObservation = useCallback(
    (detail: SentenceStudyObservationDetail, sentenceIndex = currentIndex) => {
      if (!captureSessionGuard()()) return;
      const observation = {
        studySessionId: studySessionIdRef.current,
        sequence: ++studyObservationSequenceRef.current,
        observedAt: new Date().toISOString(),
        sourceType: content.core.source_type,
        resourceId: sourceId,
        resourceTitle: article?.title,
        sentenceIndex,
        totalSentences,
        ...detail,
      } as SentenceStudyObservation;
      recordSentenceStudyObservationActivity(
        observation,
        "mobile:sentence-study",
      );
      if (detail.type === "session_completed")
        completeOptionalStudy(observation.studySessionId);
      trackEvent(
        buildSentenceStudyObservationAnalyticsEvent(observation, "mobile"),
      );
    },
    [
      article?.title,
      captureSessionGuard,
      completeOptionalStudy,
      content.core.source_type,
      currentIndex,
      sourceId,
      totalSentences,
    ],
  );
  const onHelpModeRequested = useCallback(
    (mode: SentenceHelpMode) => {
      studyHelp.noteMode(mode);
      publishSentenceStudyObservation({
        type: "assistance_requested",
        mode,
        reason: mode === "default" ? "unclear" : "mode_selected",
      });
    },
    [studyHelp.noteMode, publishSentenceStudyObservation],
  );
  const help = useMobileSentenceHelp({
    target: studyHelp.popup?.target ?? null,
    sceneKind: "sentence_study",
    isCurrent: studyHelp.popup?.isCurrent,
    beforeReveal: studyHelp.popup?.beforeReveal ?? noHelpToReveal,
    onModeRequested: onHelpModeRequested,
    onClose: studyHelp.close,
  });
  const helpActive = Boolean(studyHelp.popup);
  const helpMode = helpActive ? help.mode : undefined;
  const helpLoading = helpActive && (help.gating || help.loading);

  const sentenceStudyActivityContribution = useMemo(
    () =>
      sourceId && view === "STUDYING" && sentenceStudySentences.length > 0
        ? createFocusedSentenceActivityContribution({
            id: "mobile:sentence-study",
            platform: "mobile",
            kind: "sentence_study",
            title: article?.title || t("learning:sentenceStudy.title"),
            priority: 50,
            resource: {
              learningLanguage,
              type: "article",
              id: sourceId,
              title: article?.title,
              revision: content.core.core_revision,
            },
            sentences: sentenceStudySentences,
            currentSentenceIndex: currentIndex,
            contextVisible: false,
            session: {
              id: studySessionIdRef.current,
              current: currentIndex + 1,
              total: totalSentences,
              mode: view,
            },
            help: { active: helpActive, kind: helpMode, loading: helpLoading },
            selectedLookup: explainer.selectedWord
              ? {
                  term: explainer.selectedWord,
                  sentenceIndex: currentIndex,
                  sentenceText: currentSentence?.text,
                  sourceId,
                }
              : undefined,
          })
        : null,
    [
      learningLanguage,
      article?.title,
      content.core.core_revision,
      currentIndex,
      currentSentence?.text,
      explainer.selectedWord,
      helpActive,
      helpMode,
      helpLoading,
      sentenceStudySentences,
      sourceId,
      totalSentences,
      view,
      locale,
      t,
    ],
  );

  useFocusedActivitySource(
    "mobile:sentence-study",
    sentenceStudyActivityContribution
      ? {
          contribution: sentenceStudyActivityContribution,
          role: "primary",
          attention: "focused",
          signature: `${sourceId}:${content.core.core_revision}:${currentIndex}:${explainer.selectedWord || ""}:${helpMode || ""}:${helpLoading}`,
        }
      : null,
  );

  const [modalVisible, setModalVisible] = useState(false);
  const trackedStudySourceRef = useRef<string | null>(null);

  useEffect(() => {
    if (view !== "STUDYING" || trackedStudySourceRef.current === sourceId) {
      return;
    }
    trackedStudySourceRef.current = sourceId;
    trackEvent({
      event_name: "sentence_study_start",
      module: "sentence_study",
      action: "start_session",
      source_type: "sentence_study",
      content_id: sourceId,
    });
  }, [sourceId, view]);

  useEffect(() => {
    if (view !== "STUDYING" || startedStudySessionRef.current) return;
    startedStudySessionRef.current = true;
    publishSentenceStudyObservation({
      type: "session_started",
      resume: currentIndex > 0,
    });
  }, [currentIndex, publishSentenceStudyObservation, view]);

  const openStudyLookup = useCallback(
    async (word: string, keyWord?: string, lookupOrigin?: LookupOrigin) => {
      const current = captureItemGuard();
      if (!current() || studyHelp.isOpen()) return;
      const sentence = currentSentence?.text || "";
      try {
        if (!(await recordLookup(word))) return;
      } catch (error) {
        if (current() && !studyHelp.isOpen())
          showSentenceStudyFailure(
            error,
            "learning:sentenceStudy.errors.reviewItemNotSavedTitle",
            "learning:sentenceStudy.errors.reviewItemNotSavedMessage",
            "sentence_study.lookup_evidence.save",
          );
        return;
      }
      if (!current() || studyHelp.isOpen()) return;
      const contextStart = Math.max(0, currentIndex - 1);
      explainer.setExtraContext({
        prevSentence:
          currentIndex > 0
            ? sentenceStudySentences[currentIndex - 1] || null
            : null,
        nextSentence:
          currentIndex < sentenceStudySentences.length - 1
            ? sentenceStudySentences[currentIndex + 1] || null
            : null,
      });
      explainer.openLookup({
        text: word,
        sentence,
        keyWord,
        sceneKind: "sentence_study",
        source: {
          sourceType: "sentence_study",
          resourceId: sourceId || null,
          sourceId: sourceId ? `${sourceId}:${currentIndex}` : null,
          sourceTitle: article?.title || null,
        },
        location: { sentenceIndex: currentIndex },
        contextWindow: sentenceStudySentences
          .slice(contextStart, currentIndex + 2)
          .map((text, offset) => ({
            text: String(text),
            index: contextStart + offset,
          })),
        lookupOrigin,
      });
      sentenceStudyActivity.lookupOpened({
        sourceId: "mobile:sentence-study",
        resource: {
          type: "article",
          id: sourceId,
          title: article?.title,
        },
        sentenceIndex: currentIndex,
        term: word,
        keyWord,
        sentence,
      });
      setModalVisible(true);
    },
    [
      article?.title,
      captureItemGuard,
      currentIndex,
      currentSentence?.text,
      explainer,
      recordLookup,
      sentenceStudySentences,
      showSentenceStudyFailure,
      sourceId,
      studyHelp.isOpen,
    ],
  );

  const onWordClickWrapper = (word: string, keyWord?: string) => {
    openStudyLookup(word, keyWord);
  };

  const handleCloseModal = useCallback(() => {
    setModalVisible(false);
    explainer.closeInspector();
  }, [explainer.closeInspector]);

  const handleMarkAsKnown = useCallback(
    async (word: string) => {
      const current = captureSessionGuard();
      if (!current()) return false;
      try {
        const mastery = await lexicalMasteryApi.set({
          ...lexicalFields(word, learningLanguage),
          text: word,
          mastered: true,
        });
        if (!current()) return false;
        playMobileHaptic("confirm", current);
        const canonicalText = mastery.canonical_text;
        explainer.recordLookupInteraction({
          type: "vocabulary_mastery_changed",
          mastered: true,
        });
        setSessionLearningWords((previous) => {
          const next = new Set(previous);
          next.delete(canonicalText);
          return next;
        });
        setSessionKnownWords((previous) =>
          new Set(previous).add(canonicalText),
        );
        return true;
      } catch (error) {
        if (!current()) return false;
        void showSentenceStudyFailure(
          error,
          "learning:sentenceStudy.errors.wordNotUpdatedTitle",
          "learning:sentenceStudy.errors.wordNotUpdatedMessage",
          "vocabulary.mastery.mark_known",
        );
        return false;
      }
    },
    [
      captureSessionGuard,
      explainer.recordLookupInteraction,
      showSentenceStudyFailure,
    ],
  );

  const handleAddToReview = useCallback(
    async (word: string) => {
      const current = captureSessionGuard();
      if (!current()) return false;
      const mastery = await lexicalMasteryApi.set({
        ...lexicalFields(word, learningLanguage),
        text: word,
        mastered: false,
      });
      if (!current()) return false;
      playMobileHaptic("confirm", current);
      const canonicalText = mastery.canonical_text;
      explainer.recordLookupInteraction({
        type: "vocabulary_review_enrolled",
      });
      setSessionKnownWords((previous) => {
        const next = new Set(previous);
        next.delete(canonicalText);
        return next;
      });
      setSessionLearningWords((previous) =>
        new Set(previous).add(canonicalText),
      );
      return true;
    },
    [captureSessionGuard, explainer.recordLookupInteraction],
  );

  const handleUnclear = () => {
    if (!currentSentence || modalVisible) return;
    const current = captureItemGuard();
    if (
      studyHelp.open(
        {
          key: `${studySessionIdRef.current}:${currentIndex}`,
          text: currentSentence.text,
          contentLanguage,
          sourceId,
          sourceType: content.core.source_type,
          revision: contentRevision,
          sentenceIndex: currentIndex,
          previousSentence: sentenceStudySentences[currentIndex - 1],
          nextSentence: sentenceStudySentences[currentIndex + 1],
        },
        current,
        [],
        (error) => {
          showSentenceStudyFailure(
            error,
            "learning:sentenceStudy.errors.reviewItemNotSavedTitle",
            "learning:sentenceStudy.errors.reviewItemNotSavedMessage",
            "sentence_study.unclear_evidence.save",
          );
        },
      )
    )
      playMobileHaptic("confirm", current);
  };

  const handleGotIt = async () => {
    const current = captureSessionGuard();
    if (!current() || studyHelp.isOpen()) return;
    const { record, helpMode } = studyHelp.getAnswer();
    try {
      const fromSentenceIndex = currentIndex;
      const completed = fromSentenceIndex >= totalSentences - 1;
      if (!(await handleClear(record)) || !current()) return;
      studyHelp.reset();
      playMobileHaptic(completed ? "complete" : "confirm", current);
      publishSentenceStudyObservation(
        {
          type: "response_recorded",
          response: "got_it",
          initialResponse:
            record.initial_response === "unclear" ? "unclear" : "clear",
          helpMode,
        },
        fromSentenceIndex,
      );
      publishSentenceStudyObservation(
        {
          type: "item_advanced",
          toSentenceIndex: completed ? undefined : fromSentenceIndex + 1,
          reason: "got_it",
          completed,
        },
        fromSentenceIndex,
      );
      if (completed && !completedStudySessionRef.current) {
        completedStudySessionRef.current = true;
        publishSentenceStudyObservation(
          { type: "session_completed", studiedCount: totalSentences },
          fromSentenceIndex,
        );
      }
    } catch (error) {
      if (!current()) return;
      showSentenceStudyFailure(
        error,
        "learning:sentenceStudy.errors.responseNotSavedTitle",
        "learning:sentenceStudy.errors.responseNotSavedMessage",
        "sentence_study.response.save",
      );
    }
  };

  const handleExitStudy = useCallback(() => {
    if (
      view === "STUDYING" &&
      !completedStudySessionRef.current &&
      !exitedStudySessionRef.current
    ) {
      exitedStudySessionRef.current = true;
      publishSentenceStudyObservation({
        type: "session_exited",
        studiedCount: progress.studied_count,
        reason: "manual_exit",
      });
    }
    router.back();
  }, [progress.studied_count, publishSentenceStudyObservation, router, view]);

  return (
    <SafeAreaView
      testID="sentence-study-screen"
      onTouchStart={recordActiveLearning}
      className="flex-1 bg-surface-canvas"
      style={surfaces.page}
    >
      <Stack.Screen options={{ headerShown: false }} />

      <View
        className="h-14 flex-row items-center px-3 border-b border-border-default bg-surface-card"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <CompactHeaderButton
          accessibilityLabel={t("learning:sentenceStudy.studying.exit")}
          onPress={handleExitStudy}
          outlined
          variant="icon"
        >
          <ChevronLeft color={colors.text.secondary} size={24} />
        </CompactHeaderButton>
        <Text className="text-text-primary font-bold ml-2 text-sm">
          {t("learning:sentenceStudy.title")}
        </Text>
      </View>

      <View className="flex-1">
        {view === "LOADING" && (
          <View className="flex-1 justify-center items-center">
            <ActivityIndicator color={colors.text.primary} size="large" />
          </View>
        )}

        {view === "ERROR" && (
          <View className="flex-1 justify-center items-center p-6">
            <Text className="text-status-warning-fg text-center mb-4 font-bold">
              {t("learning:sentenceStudy.errors.unavailableTitle")}
            </Text>
            <Text className="text-text-muted text-center mb-6">
              {errorDescriptor
                ? formatMessage(errorDescriptor)
                : t("learning:sentenceStudy.errors.contentUnavailableMessage")}
            </Text>
            <TouchableOpacity
              className="bg-action-primary-bg/10 px-6 py-3 rounded-full border border-action-primary-bg/30"
              style={nativeWindFallbacks.primarySoft}
              onPress={() => router.replace(mobileRoutes.tabLibrary() as never)}
            >
              <Text className="text-action-primary-bg font-bold">
                {t("learning:sentenceStudy.actions.goToSources")}
              </Text>
            </TouchableOpacity>
          </View>
        )}

        {view === "STUDYING" && (
          <ReadingTextContext.Provider value={readingText}>
            <StudyingView
              text={currentSentence?.text || ""}
              index={currentIndex}
              total={totalSentences}
              onWordClick={onWordClickWrapper}
              onClear={handleGotIt}
              onUnclear={handleUnclear}
              collocations={filteredCollocations}
              wordbookWordSet={highlightState.wordbookWordSet}
              studyWordSet={effectiveStudyWordSet}
              studyPhraseSet={highlightState.studyPhraseSet}
              wordbookPhraseSet={highlightState.wordbookPhraseSet}
              knownWords={effectiveKnownWords}
            />
          </ReadingTextContext.Provider>
        )}

        {view === "COMPLETED" && (
          <SentenceStudyCompletedView
            completion={completion}
            onRetry={() => {
              void retryCompletion();
            }}
            onFinish={() => router.replace(mobileRoutes.tabLibrary() as never)}
          />
        )}
      </View>

      {studyHelp.popup && (
        <MobileSentenceStudyHelpPanel
          key={help.sessionKey}
          sentence={studyHelp.popup.target.text}
          help={help}
          isCurrent={studyHelp.popup.isCurrent}
          onClose={studyHelp.close}
        />
      )}

      <DictionaryModal
        visible={modalVisible}
        onClose={handleCloseModal}
        inspectorData={explainer.inspectorData}
        contextExplanation={explainer.contextExplanation}
        explanationStore={explainer.explanationStore}
        isInspecting={explainer.isInspecting}
        onRetryDictionary={explainer.retryDictionary}
        isExplaining={explainer.isExplaining}
        selectedWord={explainer.selectedWord}
        explainStyle={explainer.explainStyle}
        onExplainStyle={explainer.changeExplainStyle}
        onMarkAsKnown={handleMarkAsKnown}
        onAddToReview={handleAddToReview}
        onLookupInteraction={explainer.recordLookupInteraction}
        onLookupTerm={(term, origin) => openStudyLookup(term, term, origin)}
        currentSentenceContext={explainer.currentSentenceContext}
        contextualLookupSessionKey={explainer.contextualLookupSession?.key}
        conversation={explainer.aiConversation}
      />
    </SafeAreaView>
  );
}

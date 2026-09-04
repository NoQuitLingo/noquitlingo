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
import { lexicalMasteryApi, sentenceStudyApi } from "@lumoralingo/api";
import { message as describeMessage, type MessageKey } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { useSentenceStudy, type LookupOrigin } from "@lumoralingo/shared";
import {
  buildSentenceStudyObservationAnalyticsEvent,
  createFocusedSentenceActivityContribution,
  recordSentenceStudyObservationActivity,
  sentenceStudyActivity,
  type SentenceStudyObservation,
  type SentenceStudyObservationDetail,
} from "@lumoralingo/shared/current-activity";
import { useSettingsStore } from "@lumoralingo/store";
import { useWordExplainer } from "../../src/hooks/useWordExplainer"; // Use mobile-specific version
import {
  ChevronLeft,
  CheckCircle,
  HelpCircle,
  Search,
  Zap,
  BookOpen,
  Brain,
} from "lucide-react-native";
import { filterCollocationsByLevel } from "@lumoralingo/shared";
import { useEffectiveHighlightSets } from "../../src/lib/activeWordbookSnapshot";
import { NativeSentence } from "../../src/features/reading/native/NativeSentence";
import { DictionaryModal } from "../../src/components/DictionaryModal";
import { showNativeAlert } from "../../src/components/ui/nativeDialog";
import { showNativeNotice } from "../../src/components/ui/nativeNotice";
import { SimpleMarkdown } from "../../src/components/SimpleMarkdown";
import { useState, useRef, useCallback, useEffect, useMemo } from "react";
import EventSource from "react-native-sse";
import { getApiBaseUrl } from "../../src/lib/platform-init";
import { trackEvent, trackScreenView } from "../../src/utils/analyticsTracker";
import { buildAuthenticatedSseOptions } from "../../src/lib/authenticatedSse";
import { mobileRoutes } from "../../src/navigation/routes";
import { rgbaToken, type ColorTokens } from "../../src/styles/tokens";
import { useFocusedActivitySource } from "../../src/currentActivity/useFocusedActivitySource";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../src/utils/mobileActionFailure";
import { useMobileTheme } from "../../src/theme/mobileThemeContext";

const createSentenceStudySessionId = () => {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `sentence-study-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
};

const STAGE_CONFIG: any = {
  1: {
    color: "text-status-success-fg",
    borderColor: "border-status-success-fg",
    bgColor: "bg-status-success-fg",
    icon: Search,
    labelId: "learning:sentenceAssistance.studyStages.1",
    bgLight: "bg-status-success-fg/10",
  },
  2: {
    color: "text-category-sentenceStudy-fg",
    borderColor: "border-category-sentenceStudy-border",
    bgColor: "bg-category-sentenceStudy-bg",
    icon: Zap,
    labelId: "learning:sentenceAssistance.studyStages.2",
    bgLight: "bg-category-sentenceStudy-bg/10",
  },
  3: {
    color: "text-category-review-fg",
    borderColor: "border-category-review-border",
    bgColor: "bg-category-review-bg",
    icon: BookOpen,
    labelId: "learning:sentenceAssistance.studyStages.3",
    bgLight: "bg-category-review-bg/10",
  },
  4: {
    color: "text-category-podcast-fg",
    borderColor: "border-category-podcast-border",
    bgColor: "bg-category-podcast-bg",
    icon: Brain,
    labelId: "learning:sentenceAssistance.studyStages.4",
    bgLight: "bg-category-podcast-bg/10",
  },
};

const MobileExplanationCard = ({
  simplifiedText,
  simplifyStage,
  isSimplifying,
  onSimplifiedResponse,
}: any) => {
  const { t } = useI18n();
  const { nativeWindFallbacks, colors } = useMobileTheme();
  const config = STAGE_CONFIG[simplifyStage] || STAGE_CONFIG[1];
  const Icon = config.icon;

  if (!simplifiedText && !isSimplifying) return null;

  return (
    <View
      className="mt-6 rounded-xl overflow-hidden border"
      style={[
        nativeWindFallbacks.whiteBorder10,
        nativeWindFallbacks.bgSurface80,
      ]}
    >
      {/* Header */}
      <View
        className="p-4 border-b flex-row justify-between items-center"
        style={[
          nativeWindFallbacks.whiteBottomBorder05,
          nativeWindFallbacks.bgElevated30,
        ]}
      >
        <View className="flex-row items-center gap-3">
          <View
            className={`p-2 rounded-lg border ${config.bgColor}`}
            style={[
              nativeWindFallbacks.whiteBorder05,
              {
                backgroundColor: rgbaToken(colors.overlay.whiteRgb, 0.05),
              },
            ]}
          >
            <Icon size={16} color={getColorHex(config.color, colors)} />
          </View>
          <View>
            <Text className={`font-bold uppercase text-xs ${config.color}`}>
              {t(config.labelId)}
            </Text>
            <View className="flex-row items-center gap-1.5 mt-0.5">
              <Text className="text-xs text-text-muted">
                {t("learning:sentenceAssistance.stageProgress", {
                  stage: simplifyStage,
                  total: 4,
                })}
              </Text>
              <View className="w-1 h-1 rounded-full bg-text-muted" />
              <Text className="text-xs text-text-muted">
                {t("learning:sentenceAssistance.analysis")}
              </Text>
            </View>
          </View>
        </View>

        {isSimplifying && (
          <ActivityIndicator
            size="small"
            color={getColorHex(config.color, colors)}
          />
        )}
      </View>

      {/* Content */}
      <View className="p-4 min-h-[100px]">
        {simplifiedText ? (
          <SimpleMarkdown style={{ color: colors.text.primary, fontSize: 16 }}>
            {simplifiedText}
          </SimpleMarkdown>
        ) : (
          isSimplifying && (
            <View className="items-center justify-center py-8 opacity-50">
              <Text className="font-mono text-xs uppercase tracking-widest text-text-muted">
                {t("learning:sentenceAssistance.processing")}
              </Text>
            </View>
          )
        )}
      </View>

      {/* Actions (Integrated) */}
      {!isSimplifying && simplifiedText && (
        <View
          className="p-4 border-t flex-row gap-3 justify-center"
          style={nativeWindFallbacks.whiteTopBorder05}
        >
          <TouchableOpacity
            onPress={() => onSimplifiedResponse(false)}
            disabled={simplifyStage >= 4}
            className={`flex-1 py-3 px-4 rounded-lg border flex-row justify-center items-center ${
              simplifyStage < 4 ? "" : "bg-transparent opacity-50"
            }`}
            style={
              simplifyStage < 4
                ? [
                    nativeWindFallbacks.whiteBorder10,
                    nativeWindFallbacks.bgBase20,
                  ]
                : nativeWindFallbacks.whiteBorder05
            }
          >
            <HelpCircle
              size={16}
              color={
                simplifyStage < 4
                  ? colors.action.secondaryBg
                  : colors.text.secondary
              }
              style={{ marginRight: 8 }}
            />
            <Text
              className={`font-bold uppercase text-xs ${
                simplifyStage < 4 ? "text-text-secondary" : "text-text-muted"
              }`}
            >
              {t(
                simplifyStage < 4
                  ? "learning:study.stillUnclear"
                  : "learning:study.maxLevel",
              )}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            onPress={() => onSimplifiedResponse(true)}
            className={`flex-1 py-3 px-4 rounded-lg flex-row justify-center items-center ${config.bgColor}`}
          >
            <CheckCircle
              size={16}
              color={colors.text.primary}
              style={{ marginRight: 8 }}
            />
            <Text className="font-bold uppercase text-xs text-action-primary-fg">
              {t(
                simplifyStage === 4
                  ? "learning:study.understood"
                  : "learning:study.gotIt",
              )}
            </Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
};

// Helper to extract hex color from tailwind class (approximate)
const getColorHex = (className: string, colors: ColorTokens) => {
  if (className.includes("status-success-fg")) return colors.status.success;
  if (className.includes("category-sentenceStudy-bg"))
    return colors.status.info;
  if (className.includes("category-review-bg")) return colors.action.infoBg;
  if (className.includes("category-podcast-bg")) return colors.status.error;
  return colors.text.primary;
};

const RenderedSentence = ({
  text,
  sentenceIndex,
  collocations,
  wordbookWordSet,
  studyWordSet,
  studyPhraseSet,
  wordbookPhraseSet,
  knownWords,
  onWordClick,
}: any) => (
  <NativeSentence
    text={text || ""}
    sentenceIndex={sentenceIndex}
    showHighlights={true}
    highlightSet={wordbookWordSet}
    studyWordSet={studyWordSet}
    studyPhraseSet={studyPhraseSet}
    wordbookPhraseSet={wordbookPhraseSet}
    knownWords={knownWords}
    collocations={collocations}
    onWordPress={(word, _sentence, _index, keyWord) =>
      onWordClick(word, keyWord)
    }
  />
);

const StudyingView = ({
  sentence,
  index,
  total,
  onWordClick,
  onClear,
  onUnclear,
  isSimplifying,
  simplifiedText,
  simplifyStage,
  onUnclearResponse,
  collocations, // Add prop
  wordbookWordSet,
  studyWordSet,
  studyPhraseSet,
  wordbookPhraseSet,
  knownWords,
}: any) => {
  const { nativeWindFallbacks, colors } = useMobileTheme();
  const { t, formatter } = useI18n();
  const scrollViewRef = useRef<ScrollView>(null);

  useEffect(() => {
    if (simplifiedText && simplifiedText.length > 0 && scrollViewRef.current) {
      scrollViewRef.current.scrollToEnd({ animated: true });
    }
  }, [simplifiedText]);

  return (
    <View className="flex-1">
      {/* Progress Info Header */}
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
        <View className="h-1 flex-1 ml-4 bg-surface-raised rounded-full overflow-hidden">
          <View
            className="h-full bg-action-primary-bg"
            style={{ width: `${(index / Math.max(total, 1)) * 100}%` }}
          />
        </View>
      </View>

      <ScrollView
        ref={scrollViewRef}
        className="flex-1"
        contentContainerStyle={{
          paddingBottom: 120,
          flexGrow: 1,
          justifyContent:
            !isSimplifying && !simplifiedText ? "center" : "flex-start",
        }}
        showsVerticalScrollIndicator={true}
      >
        <View className="px-6 py-6">
          <View
            className="bg-surface-card p-6 rounded-2xl border border-border-default"
            style={nativeWindFallbacks.borderDefault}
          >
            <RenderedSentence
              text={sentence?.text}
              sentenceIndex={index}
              collocations={collocations}
              wordbookWordSet={wordbookWordSet}
              studyWordSet={studyWordSet}
              studyPhraseSet={studyPhraseSet}
              wordbookPhraseSet={wordbookPhraseSet}
              knownWords={knownWords}
              onWordClick={onWordClick}
            />
          </View>

          <MobileExplanationCard
            simplifiedText={simplifiedText}
            simplifyStage={simplifyStage}
            isSimplifying={isSimplifying}
            onSimplifiedResponse={onUnclearResponse}
          />
        </View>
      </ScrollView>

      {/* Bottom Actions - Hidden when explaining */}
      {!isSimplifying && !simplifiedText && (
        <View
          className="absolute bottom-0 left-0 right-0 px-4 pt-4 pb-12 bg-surface-canvas border-t border-border-default"
          style={nativeWindFallbacks.borderTopDefault}
        >
          <View className="flex-row gap-3">
            <TouchableOpacity
              testID="sentence-study-unclear"
              className="flex-1 bg-surface-raised py-4 rounded-xl items-center border border-border-default flex-row justify-center"
              style={nativeWindFallbacks.borderDefault}
              onPress={onUnclear}
            >
              <HelpCircle
                size={20}
                color={colors.text.primary}
                className="mr-2"
              />
              <Text className="text-text-primary font-bold uppercase text-sm">
                {t("learning:sentenceStudy.studying.unclear")}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              testID="sentence-study-clear"
              className="flex-1 bg-action-primary-bg py-4 rounded-xl items-center flex-row justify-center"
              onPress={onClear}
            >
              <CheckCircle
                size={20}
                color={colors.text.primary}
                className="mr-2"
              />
              <Text className="text-action-primary-fg font-bold uppercase text-sm">
                {t("learning:sentenceStudy.studying.clear")}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      )}
    </View>
  );
};

const CompletedView = ({ stats, onFinish }: any) => {
  const { colors, nativeWindFallbacks } = useMobileTheme();
  const { t, formatter } = useI18n();
  return (
    <View className="flex-1 p-6 items-center justify-center">
      <CheckCircle size={64} color={colors.text.primary} />
      <Text className="text-2xl font-serif font-bold text-text-primary mt-6 mb-2">
        {t("learning:sentenceStudy.completed.headline")}
      </Text>

      <View className="flex-row gap-4 mt-8 w-full">
        <View
          className="flex-1 bg-surface-card p-4 rounded-xl items-center border border-border-default"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-3xl font-mono font-bold text-action-primary-bg">
            {formatter.formatNumber(stats?.clear_count || 0)}
          </Text>
          <Text className="text-text-muted text-xs uppercase mt-1">
            {t("learning:sentenceStudy.completed.clear")}
          </Text>
        </View>
        <View
          className="flex-1 bg-surface-card p-4 rounded-xl items-center border border-border-default"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-3xl font-mono font-bold text-status-warning-fg">
            {formatter.formatNumber(stats?.unclear_count || 0)}
          </Text>
          <Text className="text-text-muted text-xs uppercase mt-1">
            {t("learning:sentenceStudy.completed.unclear")}
          </Text>
        </View>
      </View>

      <TouchableOpacity
        className="bg-surface-raised w-full py-4 rounded-full mt-12 items-center border border-border-default"
        style={nativeWindFallbacks.borderDefault}
        onPress={onFinish}
      >
        <Text className="text-text-primary font-bold">
          {t("learning:sentenceStudy.completed.returnToSources")}
        </Text>
      </TouchableOpacity>
    </View>
  );
};

function useStreamingSimplify() {
  const learningLanguage = useSettingsStore((state) => state.learningLanguage);
  const explanationLocale = useSettingsStore(
    (state) => state.explanationLocale,
  );
  const [simplifiedText, setSimplifiedText] = useState("");
  const [simplifyStage, setSimplifyStage] = useState(0); // 0 = no simplification yet
  const [isSimplifying, setIsSimplifying] = useState(false);
  const eventSourceRef = useRef<EventSource | null>(null);
  const simplifiedTextRef = useRef("");

  const simplify = useCallback(
    async (
      params: {
        sentence: string;
        simplify_type: string;
        stage: number;
        prev_sentence?: string;
        next_sentence?: string;
      },
      onUpdate: (text: string, stage: number, done: boolean) => void,
    ) => {
      if (eventSourceRef.current) {
        eventSourceRef.current.removeAllEventListeners();
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }

      setIsSimplifying(true);
      simplifiedTextRef.current = "";
      setSimplifiedText("");
      setSimplifyStage(params.stage);

      const url = `${getApiBaseUrl()}/api/sentence-study/simplify`;

      const es = new EventSource(
        url,
        await buildAuthenticatedSseOptions({
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "text/event-stream",
          },
          body: JSON.stringify({
            ...params,
            workflow: "sentence_study",
            learning_language: learningLanguage,
            explanation_locale: explanationLocale ?? "en-US",
          }),
          pollingInterval: 0,
        }),
      );

      eventSourceRef.current = es;

      es.addEventListener("message", (event) => {
        const data = event.data;
        if (!data) return;

        try {
          const parsed = JSON.parse(data);
          if (parsed.type === "chunk") {
            const newText = (simplifiedTextRef.current || "") + parsed.content;
            simplifiedTextRef.current = newText;
            setSimplifiedText(newText);
            onUpdate(newText, params.stage, false);
          } else if (parsed.type === "done") {
            const finalStage = parsed.stage || params.stage;
            setSimplifyStage(finalStage);
            setIsSimplifying(false);
            onUpdate(simplifiedTextRef.current || "", finalStage, true);
          }
        } catch (error) {
          reportMobileActionFailure(error, {
            operation: "sentence_study.simplification.parse",
            severity: "warning",
          });
          showNativeNotice({
            message: describeMessage(
              "learning:sentenceStudy.errors.invalidHelpResponse",
            ),
            tone: "warning",
            dedupeKey: "sentence-study-simplify-failed",
          });
        }
      });

      es.addEventListener("error", (event: any) => {
        reportMobileActionFailure(
          { code: event?.type || "sentence_help_stream_error" },
          { operation: "sentence_study.simplification.stream" },
        );
        setIsSimplifying(false);
        showNativeNotice({
          message: describeMessage(
            "learning:sentenceStudy.errors.helpUnavailable",
          ),
          tone: "warning",
          dedupeKey: "sentence-study-simplify-failed",
        });
      });

      es.addEventListener("close" as any, () => {
        setIsSimplifying(false);
      });
    },
    [explanationLocale, learningLanguage],
  );

  const reset = useCallback(() => {
    if (eventSourceRef.current) {
      eventSourceRef.current.removeAllEventListeners();
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
    simplifiedTextRef.current = "";
    setSimplifiedText("");
    setSimplifyStage(0); // Reset to 0 = no simplification
    setIsSimplifying(false);
  }, []);

  return {
    simplifiedText,
    simplifyStage,
    isSimplifying,
    simplify,
    reset,
  };
}

export default function StudyScreen() {
  const { surfaces, nativeWindFallbacks, colors } = useMobileTheme();
  const { t, formatMessage, locale } = useI18n();
  const showSentenceStudyFailure = useCallback(
    async (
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
      await showNativeAlert({
        title: feedback.titleDescriptor,
        message: feedback.messageDescriptor,
      });
    },
    [t],
  );
  const params = useLocalSearchParams<{ id?: string }>();
  const router = useRouter();
  const pathname = usePathname();
  const learningLanguage = useSettingsStore((state) => state.learningLanguage);
  const explanationLocale = useSettingsStore(
    (state) => state.explanationLocale,
  );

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
            onPress={() =>
              router.replace(
                mobileRoutes.tabSources({ tab: "library" }) as never,
              )
            }
          >
            <Text className="text-action-primary-bg font-bold">
              {t("learning:sentenceStudy.actions.goToSources")}
            </Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  const {
    view,
    article,
    progress,
    currentSentence,
    currentIndex,
    totalSentences,
    handleClear,
    recordAssistedResponse,
    studyHighlights,
    collocations,
    errorDescriptor,
  } = useSentenceStudy(sourceId, {
    learningLanguage,
    explanationLocale: explanationLocale ?? "en-US",
  });
  const highlightState = useEffectiveHighlightSets();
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
  const explainer = useWordExplainer();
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
  const {
    simplifiedText,
    simplifyStage,
    isSimplifying,
    simplify: streamSimplify,
    reset: resetSimplify,
  } = useStreamingSimplify();
  const studySessionIdRef = useRef(createSentenceStudySessionId());
  const studyObservationSequenceRef = useRef(0);
  const startedStudySessionRef = useRef(false);
  const completedStudySessionRef = useRef(false);
  const exitedStudySessionRef = useRef(false);
  const publishSentenceStudyObservation = useCallback(
    (detail: SentenceStudyObservationDetail, sentenceIndex = currentIndex) => {
      const observation = {
        studySessionId: studySessionIdRef.current,
        sequence: ++studyObservationSequenceRef.current,
        observedAt: new Date().toISOString(),
        sourceType: "epub",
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
      trackEvent(
        buildSentenceStudyObservationAnalyticsEvent(observation, "mobile"),
      );
    },
    [article?.title, currentIndex, sourceId, totalSentences],
  );
  const sentenceStudyActivityContribution = useMemo(
    () =>
      sourceId && sentenceStudySentences.length > 0
        ? createFocusedSentenceActivityContribution({
            id: "mobile:sentence-study",
            platform: "mobile",
            kind: "sentence_study",
            title: article?.title || t("learning:sentenceStudy.title"),
            priority: 50,
            resource: {
              type: "article",
              id: sourceId,
              title: article?.title,
            },
            sentences: sentenceStudySentences,
            currentSentenceIndex: currentIndex,
            session: {
              id: studySessionIdRef.current,
              current: currentIndex + 1,
              total: totalSentences,
              mode: view,
            },
            help: {
              active: simplifyStage > 0,
              stage: simplifyStage || undefined,
              kind: simplifyStage > 0 ? "meaning" : undefined,
              loading: isSimplifying,
            },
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
      article?.title,
      currentIndex,
      currentSentence?.text,
      explainer.selectedWord,
      isSimplifying,
      sentenceStudySentences,
      simplifyStage,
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
          signature: `${sourceId}:${currentIndex}:${explainer.selectedWord || ""}:${simplifyStage}:${isSimplifying}`,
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
      const sentence = currentSentence?.text || "";
      const cleanWord = word.toLowerCase().trim();
      if (sourceId && sentence && cleanWord) {
        try {
          await sentenceStudyApi.recordReviewEvidence({
            source_id: sourceId,
            sentence_index: currentIndex,
            sentence_text: sentence,
            reason: "lookup",
            highlighted_items: [cleanWord],
            difficulty_type: "vocabulary",
          });
        } catch (error) {
          await showSentenceStudyFailure(
            error,
            "learning:sentenceStudy.errors.reviewItemNotSavedTitle",
            "learning:sentenceStudy.errors.reviewItemNotSavedMessage",
            "sentence_study.lookup_evidence.save",
          );
          return;
        }
      }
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
      currentIndex,
      currentSentence?.text,
      explainer,
      sentenceStudySentences,
      showSentenceStudyFailure,
      sourceId,
    ],
  );

  const onWordClickWrapper = (word: string, keyWord?: string) => {
    openStudyLookup(word, keyWord);
  };

  const handleCloseModal = () => {
    setModalVisible(false);
    explainer.closeInspector();
  };

  const handleMarkAsKnown = useCallback(
    async (word: string) => {
      try {
        const mastery = await lexicalMasteryApi.set({
          text: word,
          mastered: true,
        });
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
        handleCloseModal();
      } catch (error) {
        void showSentenceStudyFailure(
          error,
          "learning:sentenceStudy.errors.wordNotUpdatedTitle",
          "learning:sentenceStudy.errors.wordNotUpdatedMessage",
          "vocabulary.mastery.mark_known",
        );
      }
    },
    [explainer.recordLookupInteraction, showSentenceStudyFailure],
  );

  const handleAddToReview = useCallback(
    async (word: string) => {
      try {
        const mastery = await lexicalMasteryApi.set({
          text: word,
          mastered: false,
        });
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
        handleCloseModal();
      } catch (error) {
        void showSentenceStudyFailure(
          error,
          "learning:sentenceStudy.errors.wordNotAddedTitle",
          "learning:sentenceStudy.errors.wordNotAddedMessage",
          "vocabulary.review.add",
        );
      }
    },
    [explainer.recordLookupInteraction, showSentenceStudyFailure],
  );

  const handleUnclear = useCallback(async () => {
    if (!currentSentence) return;

    const isInitialRequest = simplifyStage === 0;
    if (isInitialRequest) {
      try {
        await sentenceStudyApi.recordReviewEvidence({
          source_id: sourceId,
          sentence_index: currentIndex,
          sentence_text: currentSentence.text,
          reason: "sentence_unclear",
          highlighted_items: [],
          difficulty_type: "meaning",
        });
      } catch (error) {
        await showSentenceStudyFailure(
          error,
          "learning:sentenceStudy.errors.reviewItemNotSavedTitle",
          "learning:sentenceStudy.errors.reviewItemNotSavedMessage",
          "sentence_study.unclear_evidence.save",
        );
        return;
      }
    }

    // If no simplification yet (stage 0), start at stage 1
    // Otherwise, go to next stage
    const nextStage = isInitialRequest ? 1 : Math.min(simplifyStage + 1, 4);
    publishSentenceStudyObservation({
      type: "assistance_requested",
      stage: nextStage,
      reason: isInitialRequest ? "unclear" : "go_deeper",
    });

    const params = {
      sentence: currentSentence.text,
      simplify_type: "meaning",
      stage: nextStage,
      prev_sentence: null,
      next_sentence: null,
    };

    streamSimplify(params, () => {});
    trackEvent({
      event_name: "sentence_study_mark_unclear",
      module: "sentence_study",
      action: "mark_unclear",
      source_type: "sentence_study",
      content_id: sourceId,
      count: nextStage,
    });
  }, [
    currentIndex,
    currentSentence,
    publishSentenceStudyObservation,
    simplifyStage,
    showSentenceStudyFailure,
    sourceId,
    streamSimplify,
  ]);

  // Wrapped handleClear to reset simplification state
  const handleClearWithReset = useCallback(async () => {
    try {
      const fromSentenceIndex = currentIndex;
      const completed = fromSentenceIndex >= totalSentences - 1;
      await handleClear();
      publishSentenceStudyObservation(
        {
          type: "response_recorded",
          response: "clear",
          advances: true,
        },
        fromSentenceIndex,
      );
      publishSentenceStudyObservation(
        {
          type: "item_advanced",
          toSentenceIndex: completed ? undefined : fromSentenceIndex + 1,
          reason: "clear",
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
      resetSimplify();
      trackEvent({
        event_name: "sentence_study_mark_clear",
        module: "sentence_study",
        action: "mark_clear",
        source_type: "sentence_study",
        content_id: sourceId,
      });
    } catch (error) {
      void showSentenceStudyFailure(
        error,
        "learning:sentenceStudy.errors.responseNotSavedTitle",
        "learning:sentenceStudy.errors.responseNotSavedMessage",
        "sentence_study.response.clear.save",
      );
    }
  }, [
    currentIndex,
    handleClear,
    publishSentenceStudyObservation,
    resetSimplify,
    showSentenceStudyFailure,
    sourceId,
    totalSentences,
  ]);

  const handleUnclearResponse = useCallback(
    async (gotIt: boolean) => {
      const fromSentenceIndex = currentIndex;
      try {
        const result = await recordAssistedResponse(gotIt, {
          stage: simplifyStage,
          simplifyType: "meaning",
          continueAssistance: false,
        });
        publishSentenceStudyObservation(
          {
            type: "response_recorded",
            response: gotIt ? "got_it" : "still_unclear",
            helpStage: result.stage,
            advances: result.advances,
          },
          fromSentenceIndex,
        );
        if (result.advances) {
          const completed = fromSentenceIndex >= totalSentences - 1;
          publishSentenceStudyObservation(
            {
              type: "item_advanced",
              toSentenceIndex: completed ? undefined : fromSentenceIndex + 1,
              reason: gotIt ? "got_it" : "max_stage",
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
          resetSimplify();
        } else {
          await handleUnclear();
        }
      } catch (error) {
        void showSentenceStudyFailure(
          error,
          "learning:sentenceStudy.errors.responseNotSavedTitle",
          "learning:sentenceStudy.errors.responseNotSavedMessage",
          "sentence_study.response.assisted.save",
        );
      }
    },
    [
      currentIndex,
      handleUnclear,
      publishSentenceStudyObservation,
      recordAssistedResponse,
      resetSimplify,
      showSentenceStudyFailure,
      simplifyStage,
      totalSentences,
    ],
  );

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
      className="flex-1 bg-surface-canvas"
      style={surfaces.page}
    >
      <Stack.Screen options={{ headerShown: false }} />

      <View
        className="h-14 flex-row items-center px-4 border-b border-border-default bg-surface-card"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <TouchableOpacity
          onPress={handleExitStudy}
          className="p-2 -ml-2"
          accessibilityRole="button"
          accessibilityLabel={t("learning:sentenceStudy.studying.exit")}
        >
          <ChevronLeft color={colors.text.secondary} size={24} />
        </TouchableOpacity>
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
              onPress={() =>
                router.replace(
                  mobileRoutes.tabSources({ tab: "library" }) as never,
                )
              }
            >
              <Text className="text-action-primary-bg font-bold">
                {t("learning:sentenceStudy.actions.goToSources")}
              </Text>
            </TouchableOpacity>
          </View>
        )}

        {view === "STUDYING" && (
          <StudyingView
            sentence={currentSentence}
            index={currentIndex}
            total={totalSentences}
            onWordClick={onWordClickWrapper}
            onClear={handleClearWithReset}
            onUnclear={handleUnclear}
            isSimplifying={isSimplifying}
            simplifiedText={simplifiedText}
            simplifyStage={simplifyStage}
            onUnclearResponse={handleUnclearResponse}
            collocations={filteredCollocations}
            wordbookWordSet={highlightState.wordbookWordSet}
            studyWordSet={effectiveStudyWordSet}
            studyPhraseSet={highlightState.studyPhraseSet}
            wordbookPhraseSet={highlightState.wordbookPhraseSet}
            knownWords={effectiveKnownWords}
          />
        )}

        {view === "COMPLETED" && (
          <CompletedView
            stats={studyHighlights}
            onFinish={() =>
              router.replace(
                mobileRoutes.tabSources({ tab: "library" }) as never,
              )
            }
          />
        )}
      </View>

      <DictionaryModal
        visible={modalVisible}
        onClose={handleCloseModal}
        inspectorData={explainer.inspectorData}
        contextExplanation={explainer.contextExplanation}
        explanationStore={explainer.explanationStore}
        isInspecting={explainer.isInspecting}
        isExplaining={explainer.isExplaining}
        selectedWord={explainer.selectedWord}
        explainStyle={explainer.explainStyle}
        generatedImage={explainer.generatedImage}
        isGeneratingImage={explainer.isGeneratingImage}
        imagePrompt={explainer.imagePrompt}
        onExplainStyle={explainer.changeExplainStyle}
        onGenerateImage={explainer.generateImage}
        onMarkAsKnown={handleMarkAsKnown}
        onAddToReview={handleAddToReview}
        onPlayAudio={() => {}}
        onLookupInteraction={explainer.recordLookupInteraction}
        onLookupTerm={(term, origin) => openStudyLookup(term, term, origin)}
        currentSentenceContext={explainer.currentSentenceContext}
        contextualLookupSessionKey={explainer.contextualLookupSession?.key}
        conversation={
          explainer.contextualLookupSession ? explainer.conversation : undefined
        }
      />
    </SafeAreaView>
  );
}

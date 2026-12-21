import React, {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
} from "react";
import {
  View,
  Text,
  Modal,
  useWindowDimensions,
  Pressable,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
} from "react-native";
import {
  Volume2,
  Download,
  RefreshCw,
  Check,
  Plus,
  FileText,
  Loader2,
  BookOpen,
  Languages,
  Mic,
  Calendar,
  Puzzle,
  X,
} from "lucide-react-native";
import {
  GestureDetector,
  GestureHandlerRootView,
} from "react-native-gesture-handler";
import Reanimated, {
  measure,
  useAnimatedRef,
  useAnimatedStyle,
  useScrollOffset,
  useSharedValue,
} from "react-native-reanimated";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import {
  PinnedSection,
  ReadingAnchor,
  ReflowBoundary,
  type SectionPosition,
} from "../../modules/reading-end-anchor";
import { useModalSheetMotion } from "./ui/useModalSheetMotion";
import { vocabularyApi } from "@lumoralingo/api";
import { useSettingsStore } from "@lumoralingo/store";
import { message } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  modalStatusCorner,
  modalSupportedOrientations,
  useIOSKeyboardInset,
  useModalFrame,
  useModalInsets,
} from "./ui/modalLayout";
import {
  useLookupReviewToggle,
  type ContextualLookupConversationViewModel,
  type LookupObservationDetail,
  type LookupOrigin,
  type LookupReviewAction,
  type useSentenceHelp,
} from "@lumoralingo/shared";
import DictionaryResults from "./DictionaryResults";
import { ReviewHelpDisclosure } from "./ReviewHelpDisclosure";
import { router } from "expo-router";
import { DeviceDictionaryBody } from "./DeviceDictionaryBody";
import type { InspectorSourceData } from "@lumoralingo/shared";
import {
  CompactLookupKeyboardContext,
  DictionaryConversationComposer,
  DictionaryConversationSection,
} from "./DictionaryConversationSection";
import { SimpleMarkdown } from "./SimpleMarkdown";
import { NativeDialogHost } from "./ui/NativeDialogHost";
import { useAiFeaturePermission } from "../features/ai-consent/useAiPermissions";
import { SettingsActionButton } from "../features/settings/ExpoSettingsControls";
import { NativeNoticeHost } from "./ui/NativeNoticeHost";
import { dismissNativeNotice, showNativeNotice } from "./ui/nativeNotice";
import { ReadFailureRow } from "./ui/ReadFailureRow";
import { RetryIconButton } from "./ui/RetryIconButton";
import { StreamingSimpleMarkdown } from "./StreamingSimpleMarkdown";
import { getDictionaryModalResetToken } from "./dictionaryModalState";
import { useDictionaryTabs } from "./useDictionaryTabs";
import { useEffectiveHighlightSets } from "../lib/activeWordbookSnapshot";
import { getMobileClientCache } from "../lib/mobileClientCache";
import { useBoundedViewport } from "../lib/mobileWindowInsets";
import {
  emphasizeVocabularyTermInMarkdown,
  getVocabularySourceDisplay,
  groupVocabularyUsagesBySource,
  type VocabularyContextItem,
  type VocabularyUsageGroup,
} from "./dictionaryContextItems";
import type { MobileExplanationStore } from "../contextualLookup/mobileExplanationStore";
import { rgbaToken } from "../styles/tokens";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../utils/mobileActionFailure";
import { useMobileTheme, useThemedStyles } from "../theme/mobileThemeContext";
import { createThemedStyles } from "../theme/mobileTheme";
import { useLookupPronunciation } from "../hooks/useLookupPronunciation";
import {
  isNanoPreparing,
  nanoPreparationMessage,
  type NanoPreparationStatus,
} from "@lumoralingo/shared/speech/nano/preparation";

type ActiveTab = string;

const SECONDARY_LOOKUP_DELAY_MS = 450;
const EMPTY_CONTEXT_ITEMS: VocabularyContextItem[] = [];
const EMPTY_USAGE_GROUPS: VocabularyUsageGroup[] = [];
const hiddenTabStyle = StyleSheet.create({
  hidden: { display: "none" },
}).hidden;

const dictionaryExplanationStyles = createThemedStyles(({ colors }) => ({
  section: {
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
  },
}));

const dictionaryHeaderStyles = StyleSheet.create({
  titleContainer: {
    flexShrink: 1,
    minWidth: 0,
  },
  fixedAction: {
    flexShrink: 0,
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
});

const vocabularyContextStyles = createThemedStyles(({ colors }) => ({
  sentence: {
    color: colors.text.secondary,
    fontFamily: "Merriweather",
    fontSize: 14,
    lineHeight: 24,
  },
}));

const dictionaryTabStyles = StyleSheet.create({
  tabUnderline: {
    borderBottomWidth: 2,
  },
  tabRow: {
    alignItems: "stretch",
    flexDirection: "row",
    gap: 8,
  },
  sourceTabs: {
    flex: 1,
    minWidth: 0,
  },
  sourceTabsContent: {
    gap: 8,
    paddingBottom: 4,
  },
  sourceTab: {
    maxWidth: 160,
    minWidth: 112,
  },
  utilityTab: {
    minWidth: 82,
  },
  balancedTab: {
    flex: 1,
    minWidth: 0,
  },
});

const dictionaryTabDividerStyles = createThemedStyles(({ colors }) => ({
  sourceBoundary: {
    borderEndWidth: StyleSheet.hairlineWidth,
    borderEndColor: colors.border.subtle,
  },
}));

interface DictionaryDisplayTab {
  key: string;
  label: string;
  entries: any[];
  payload?: InspectorSourceData;
}

export const getLoopedDictionaryTabs = (
  dictionaryTabs: DictionaryDisplayTab[],
) => {
  if (dictionaryTabs.length <= 1) return dictionaryTabs;
  return [...dictionaryTabs, dictionaryTabs[0]];
};

import {
  DEFAULT_LEARNING_LANGUAGE,
  type LearningLanguage,
} from "@lumoralingo/language-core";

interface DictionaryModalProps {
  visible: boolean;
  onClose: () => void;
  meaningExposureKey?: string;
  onMeaningExposure?: (
    word: string,
    sentence: string | null,
    kind: "full_meaning" | "follow_up",
    eventId: string,
  ) => Promise<boolean>;
  inspectorData: any;
  contextExplanation: string | null;
  explanationResponseId?: string | null;
  explanationStore?: MobileExplanationStore;
  isInspecting: boolean;
  onRetryDictionary?: () => void;
  isExplaining: boolean;
  selectedWord: string | null;
  explainStyle: string;
  onExplainStyle: (style: string) => void;
  onMarkAsKnown: LookupReviewAction;
  onAddToReview?: LookupReviewAction;
  showVocabularyActions?: boolean | "mark-known";
  autoPronounce?: boolean;
  onPronunciationStarted?: (text: string, trigger: "explicit" | "auto") => void;
  onLookupInteraction?: (
    detail: Extract<
      LookupObservationDetail,
      { type: "pronunciation_requested" } | { type: "section_viewed" }
    >,
  ) => void;
  onLookupTerm?: (term: string, origin?: LookupOrigin) => void;
  onUserActivity?: () => void;
  currentSentenceContext: string;
  lookupSourceMeta?: {
    sourceType?: string;
    sourceId?: string | null;
    sourceTitle?: string | null;
    chapterTitle?: string | null;
  };
  contextualLookupSessionKey?: string | null;
  conversation?: ContextualLookupConversationViewModel;
}

const subscribeToNothing = () => () => undefined;

const useExplanationText = (
  store: MobileExplanationStore | undefined,
  fallback: string,
) => {
  const getFallbackSnapshot = useCallback(() => fallback, [fallback]);
  return useSyncExternalStore(
    store?.subscribe ?? subscribeToNothing,
    store?.getSnapshot ?? getFallbackSnapshot,
    store?.getSnapshot ?? getFallbackSnapshot,
  );
};

export const getSourceIcon = (sourceType: string) => {
  const normalizedSourceType = sourceType.toLowerCase();
  if (normalizedSourceType.includes("epub")) return BookOpen;
  if (normalizedSourceType.includes("podcast")) return Mic;
  if (normalizedSourceType.includes("browser_extension")) return Puzzle;
  return FileText;
};

function VocabularyContextCard({
  item,
  selectedWord,
  contextCount,
}: {
  item: VocabularyContextItem;
  selectedWord: string | null;
  contextCount?: number;
}) {
  const { t, formatter } = useI18n();
  const { nativeWindFallbacks, colors } = useMobileTheme();
  const themedVocabularyContextStyles = useThemedStyles(
    vocabularyContextStyles,
  );
  const SourceIcon = getSourceIcon(item.source_type || "");
  const { primaryTitle, secondaryTitle } = getVocabularySourceDisplay(item);

  return (
    <View
      className="mb-3 rounded-xl border border-border bg-surface-raised p-4"
      style={nativeWindFallbacks.borderDefault}
    >
      <View className="flex-row items-center justify-between mb-2">
        <View className="flex-row items-center flex-1 mr-3">
          <View className="rounded bg-surface-card p-1 mr-2">
            <SourceIcon size={12} color={colors.text.muted} />
          </View>
          <Text className="text-[10px] font-bold uppercase tracking-wider text-text-muted font-mono">
            {item.source_type
              ? item.source_type.replace(/_/g, " ")
              : t("dictionary:sources.unknown")}
          </Text>
        </View>
        <View className="flex-row items-center">
          <Calendar size={11} color={colors.text.muted} />
          <Text className="text-[10px] text-text-muted font-mono ml-1">
            {formatter.formatInstant(item.created_at, {
              month: "short",
              day: "numeric",
            }) || t("dictionary:context.dateUnknown")}
          </Text>
        </View>
      </View>

      <View className="mb-2">
        <Text
          className="text-xs font-medium text-text-secondary"
          numberOfLines={1}
        >
          {primaryTitle}
          {contextCount && contextCount > 1
            ? ` ${t("dictionary:context.contextCount", {
                count: contextCount,
                formattedCount: formatter.formatNumber(contextCount),
              })}`
            : ""}
        </Text>
        {secondaryTitle ? (
          <Text
            className="mt-0.5 text-[10px] text-text-muted"
            numberOfLines={1}
          >
            {secondaryTitle}
          </Text>
        ) : null}
      </View>

      <SimpleMarkdown compact style={themedVocabularyContextStyles.sentence}>
        {emphasizeVocabularyTermInMarkdown(item.context_sentence, selectedWord)}
      </SimpleMarkdown>
    </View>
  );
}

function VocabularyContextSection({
  activeTab,
  selectedWord,
  history,
  groupedUsages,
  isHistoryLoading,
  isUsagesLoading,
}: {
  activeTab: "USAGES" | "HISTORY";
  selectedWord: string | null;
  history: VocabularyContextItem[];
  groupedUsages: VocabularyUsageGroup[];
  isHistoryLoading: boolean;
  isUsagesLoading: boolean;
}) {
  const { t, formatter } = useI18n();
  const { nativeWindFallbacks, colors } = useMobileTheme();
  const isUsages = activeTab === "USAGES";
  const isLoading = isUsages ? isUsagesLoading : isHistoryLoading;
  const contextCount = isUsages
    ? groupedUsages.reduce((total, group) => total + group.items.length, 0)
    : history.length;

  return (
    <View className="mx-4 mt-4">
      {isUsages ? (
        <View className="flex-row items-center justify-between mb-3">
          <Text className="text-xs font-bold uppercase tracking-wider text-text-muted font-mono">
            {t("dictionary:context.otherUsages")}
          </Text>
          <Text className="text-[10px] text-text-muted font-mono uppercase">
            {t("dictionary:context.usageCapacity", {
              count: contextCount,
              formattedCount: formatter.formatNumber(contextCount),
              formattedMaximum: formatter.formatNumber(10),
            })}
          </Text>
        </View>
      ) : null}

      {isLoading ? (
        <View
          className="rounded-xl border border-border bg-surface-raised p-4 flex-row items-center"
          style={nativeWindFallbacks.borderDefault}
        >
          <ActivityIndicator size="small" color={colors.text.muted} />
          <Text className="text-text-muted text-xs ml-2 font-mono">
            {isUsages
              ? t("dictionary:context.loadingUsages")
              : t("dictionary:context.loadingHistory")}
          </Text>
        </View>
      ) : isUsages ? (
        groupedUsages.length === 0 ? (
          <View
            className="rounded-xl border border-border bg-surface-raised p-4"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text className="text-text-muted text-xs leading-5">
              {t("dictionary:context.emptyUsages")}
            </Text>
          </View>
        ) : (
          groupedUsages.map((group, groupIdx) => (
            <VocabularyContextCard
              key={`${group.sourceType}:${group.sourceLabel}:${groupIdx}`}
              selectedWord={selectedWord}
              item={{
                ...group.items[0],
                source_type: group.sourceType,
                source_title: group.sourceLabel,
                created_at: group.createdAt,
                context_sentence: group.items
                  .map((entry) => entry.context_sentence)
                  .join("\n\n"),
              }}
              contextCount={group.items.length}
            />
          ))
        )
      ) : history.length === 0 ? (
        <View
          className="rounded-xl border border-border bg-surface-raised p-4"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-text-muted text-xs leading-5">
            {t("dictionary:context.emptyHistory")}
          </Text>
        </View>
      ) : (
        history.map((item, idx) => (
          <VocabularyContextCard
            key={`${item.id ?? idx}:${item.created_at}`}
            item={item}
            selectedWord={selectedWord}
          />
        ))
      )}
    </View>
  );
}

export const DictionaryModalHeader = memo(function DictionaryModalHeader({
  selectedWord,
  isPlaying,
  onPlayAudio,
  onPronunciationRequested,
  allowPronunciation = true,
  pronunciationText = selectedWord,
  preparationStatus,
  onRetryDictionary,
  reviewAction,
}: {
  selectedWord: string | null;
  isPlaying: boolean;
  onPlayAudio: (text: string) => void;
  onPronunciationRequested?: () => void;
  allowPronunciation?: boolean;
  pronunciationText?: string | null;
  preparationStatus?: NanoPreparationStatus;
  onRetryDictionary?: () => void;
  reviewAction?: React.ReactNode;
}) {
  const { t, formatMessage } = useI18n();
  const preparing = preparationStatus
    ? isNanoPreparing(preparationStatus)
    : false;
  const needsPreparation = Boolean(
    preparationStatus && preparationStatus !== "ready",
  );
  const preparationLabel = preparing
    ? formatMessage(nanoPreparationMessage(preparationStatus!))
    : t(
        preparationStatus === "error"
          ? "settings:lookupPronunciation.preparationRetry"
          : "settings:lookupPronunciation.preparationStart",
      );
  const { nativeWindFallbacks, colors } = useMobileTheme();
  return (
    <View
      className="flex-row items-center gap-2 px-4 pb-3 border-b border-border"
      style={nativeWindFallbacks.borderBottomDefault}
    >
      <View className="flex-row items-center flex-1 min-w-0">
        {/* Shrink a wrapper rather than the native Text itself. Some Android
            densities round a phrase onto a second line only after Yoga has
            measured the shrinkable Text as one line, clipping the last word. */}
        <View
          testID="dictionary-modal-title-container"
          className="mr-3"
          style={dictionaryHeaderStyles.titleContainer}
        >
          <Text
            testID="dictionary-modal-title"
            accessibilityRole="header"
            className="text-2xl font-bold text-text-primary font-serif"
            numberOfLines={2}
          >
            {selectedWord || t("dictionary:status.lookingUp")}
          </Text>
        </View>
        {selectedWord && allowPronunciation && (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={
              needsPreparation
                ? preparationLabel
                : t("dictionary:actions.playPronunciationFor", {
                    term: pronunciationText || selectedWord,
                  })
            }
            accessibilityState={{
              busy: isPlaying || preparing,
              disabled: preparing,
            }}
            disabled={preparing}
            onPress={() => {
              if (!needsPreparation) onPronunciationRequested?.();
              onPlayAudio(selectedWord);
            }}
            className="p-2 bg-surface-card rounded-full border border-border"
            style={[
              nativeWindFallbacks.borderDefault,
              dictionaryHeaderStyles.fixedAction,
            ]}
          >
            {preparing ? (
              <ActivityIndicator size="small" color={colors.text.muted} />
            ) : preparationStatus === "error" ? (
              <RefreshCw size={18} color={colors.text.muted} />
            ) : needsPreparation ? (
              <Download size={18} color={colors.text.muted} />
            ) : (
              <Volume2
                size={18}
                color={isPlaying ? colors.text.primary : colors.text.muted}
              />
            )}
          </TouchableOpacity>
        )}
      </View>
      {onRetryDictionary ? (
        <RetryIconButton
          onPress={onRetryDictionary}
          accessibilityLabel={t("common:actions.retry")}
        />
      ) : null}
      {reviewAction}
    </View>
  );
});

export function DictionaryReviewToggle({
  learningLanguage = DEFAULT_LEARNING_LANGUAGE,
  term,
  onAddToReview,
  onMarkAsKnown,
  markKnownOnly,
}: {
  learningLanguage?: LearningLanguage;
  term: string;
  markKnownOnly?: boolean;
  onAddToReview: LookupReviewAction;
  onMarkAsKnown: LookupReviewAction;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const highlights = useEffectiveHighlightSets(learningLanguage);
  const { action, pending, press } = useLookupReviewToggle({
    learningLanguage,
    term,
    highlights,
    onAddToReview,
    onMarkAsKnown,
    markKnownOnly,
    onError: (error, attemptedAction) => {
      const adding = attemptedAction === "add";
      const feedback = getMobileActionFailureFeedback(
        error,
        {
          messageDescriptor: message(
            adding
              ? "learning:sentenceStudy.errors.wordNotAddedMessage"
              : "reading:feedback.wordNotKnownMessage",
          ),
        },
        {
          operation: adding ? "lookup.review.add" : "lookup.review.mark_known",
        },
      );
      showNativeNotice({
        message: feedback.messageDescriptor,
        tone: "warning",
      });
    },
  });
  const markKnown = action === "mark-known";
  const Icon = markKnown ? Check : Plus;
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={t(
        markKnown
          ? "dictionary:actions.markKnown"
          : "dictionary:actions.addToReview",
      )}
      accessibilityState={{ disabled: pending, busy: pending }}
      disabled={pending}
      onPress={() => void press()}
      style={dictionaryHeaderStyles.fixedAction}
    >
      {pending ? (
        <ActivityIndicator size="small" color={colors.text.muted} />
      ) : (
        <Icon
          size={markKnown ? 18 : 20}
          color={markKnown ? colors.action.primaryBg : colors.text.secondary}
        />
      )}
    </TouchableOpacity>
  );
}

export const DictionaryExplanationSection = memo(
  function DictionaryExplanationSection({
    contextExplanation,
    explanationResponseId,
    explanationStore,
    isExplaining,
    fromStream = isExplaining,
    selectedWord,
    explainStyle,
    onExplainStyle,
    onScrollToTop,
    revealKey,
    onBeforeExpose,
  }: {
    contextExplanation: string | null;
    explanationResponseId?: string | null;
    explanationStore?: MobileExplanationStore;
    isExplaining: boolean;
    fromStream?: boolean;
    selectedWord?: string | null;
    explainStyle: string;
    onExplainStyle: (style: "simple" | "deep") => void;
    onScrollToTop: () => void;
    revealKey?: string;
    onBeforeExpose?: (eventId: string) => Promise<boolean>;
  }) {
    const { t } = useI18n();
    const { colors, nativeWindFallbacks } = useMobileTheme();
    const themedDictionaryExplanationStyles = useThemedStyles(
      dictionaryExplanationStyles,
    );
    // Lookup streams through the leaf store; sentence help supplies admitted
    // text directly. Both use the same loading, reveal and completed states.
    const streamedExplanation = useExplanationText(
      explanationStore,
      fromStream ? (contextExplanation ?? "") : "",
    );
    // A retained store may still hold the previous response while the owner
    // opens a cached result. Never admit those bytes under the new generation.
    const currentStream =
      !explanationResponseId ||
      explanationStore?.getResponseId() === explanationResponseId
        ? streamedExplanation
        : "";
    const displayedExplanation = currentStream || contextExplanation || "";
    const hasStreamText = Boolean(currentStream);

    if (!displayedExplanation && !isExplaining) {
      return null;
    }

    return (
      <ReviewHelpDisclosure
        identity={
          explanationResponseId ? (revealKey ?? explanationResponseId) : null
        }
        available={Boolean(displayedExplanation.trim())}
        onExpose={onBeforeExpose}
      >
        <View
          testID="dictionary-explanation-section"
          className="m-4 rounded-xl border p-4"
          style={themedDictionaryExplanationStyles.section}
        >
          {displayedExplanation ? (
            <StreamingSimpleMarkdown
              compact
              isStreaming={isExplaining && hasStreamText}
              paceOnMount={hasStreamText}
              revealKey={
                revealKey || `${selectedWord || "lookup"}:${explainStyle}`
              }
              style={{
                color: colors.text.primary,
                lineHeight: 22,
                fontSize: 16,
              }}
            >
              {displayedExplanation}
            </StreamingSimpleMarkdown>
          ) : (
            <Text className="text-text-primary leading-7 font-serif text-base">
              {t("dictionary:status.analyzing")}
            </Text>
          )}

          {isExplaining && !hasStreamText && displayedExplanation ? (
            <ActivityIndicator
              accessibilityRole="progressbar"
              accessibilityLabel={t("dictionary:status.analyzing")}
              color={colors.action.primaryBg}
              className="mt-3 h-10"
            />
          ) : null}
          {!isExplaining && contextExplanation && (
            <View
              className="mt-3 flex-row gap-2 border-t border-action-primary-bg/20 pt-2"
              style={nativeWindFallbacks.primaryTopBorder20}
            >
              {explainStyle !== "simple" && (
                <TouchableOpacity
                  onPress={() => {
                    onExplainStyle("simple");
                    onScrollToTop();
                  }}
                  className="flex-1 py-1.5 border border-action-primary-bg/30 rounded flex-row items-center justify-center gap-1"
                  style={nativeWindFallbacks.primarySoft}
                >
                  <BookOpen size={12} color={colors.action.primaryBg} />
                  <Text className="text-action-primary-bg text-xs font-mono uppercase">
                    {t("learning:dictionary.actions.simpler")}
                  </Text>
                </TouchableOpacity>
              )}
              {explainStyle !== "deep" && (
                <TouchableOpacity
                  onPress={() => {
                    onExplainStyle("deep");
                    onScrollToTop();
                  }}
                  className="flex-1 py-1.5 border border-status-warning-fg/30 rounded flex-row items-center justify-center gap-1"
                  style={nativeWindFallbacks.warningSoft}
                >
                  <Languages size={12} color={colors.status.warning} />
                  <Text className="text-status-warning-fg text-xs font-mono uppercase">
                    {t("learning:dictionary.actions.goDeeper")}
                  </Text>
                </TouchableOpacity>
              )}
            </View>
          )}
        </View>
      </ReviewHelpDisclosure>
    );
  },
);

const DictionaryLoadingState = memo(function DictionaryLoadingState({
  isVisible,
}: {
  isVisible: boolean;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  if (!isVisible) return null;

  return (
    <View
      accessible
      accessibilityLabel={t("dictionary:status.lookingUpDefinition")}
      accessibilityLiveRegion="polite"
      accessibilityRole="progressbar"
      className="flex-row items-center justify-center py-8 space-x-2"
    >
      <ActivityIndicator size="large" color={colors.text.primary} />
      <Text className="text-text-muted text-sm ml-2 uppercase tracking-widest font-mono">
        {t("dictionary:status.lookingUpDefinition")}
      </Text>
    </View>
  );
});

export const DictionaryTabBar = memo(function DictionaryTabBar({
  selectedWord,
  dictionaryTabs,
  effectiveTab,
  usagesCount,
  historyCount,
  onTabChange,
  localOnly = false,
}: {
  selectedWord: string | null;
  dictionaryTabs: DictionaryDisplayTab[];
  effectiveTab: ActiveTab;
  usagesCount: number;
  historyCount: number;
  onTabChange: (tab: ActiveTab) => void;
  localOnly?: boolean;
}) {
  const { t, formatter } = useI18n();
  const { nativeWindFallbacks } = useMobileTheme();
  const themedTabDividerStyles = useThemedStyles(dictionaryTabDividerStyles);
  const sourceTabsRef = useRef<ScrollView>(null);
  const sourceTabPositions = useRef(new Map<string, number>());
  const sourceTabViewport = useRef(0);
  const sourceTabContentWidth = useRef(0);
  const lastSourceAlignment = useRef<string | null>(null);
  // Phones use the loop copy to scroll the selected source to the start.
  // A wide pane can expose both copies at once, so only loop there on overflow.
  const bounded = useBoundedViewport();
  const [sourceTabsWidth, setSourceTabsWidth] = useState(0);
  const [sourceViewportWidth, setSourceViewportWidth] = useState(0);
  const loopedDictionaryTabs = useMemo(
    () =>
      !bounded ||
      (sourceViewportWidth > 0 && sourceTabsWidth > sourceViewportWidth + 1)
        ? getLoopedDictionaryTabs(dictionaryTabs)
        : dictionaryTabs,
    [bounded, dictionaryTabs, sourceTabsWidth, sourceViewportWidth],
  );
  const hasMultipleDictionaryTabs = dictionaryTabs.length > 1;
  const singleDictionaryTab =
    dictionaryTabs.length === 1 ? dictionaryTabs[0] : null;

  const alignSelectedSource = useCallback(() => {
    const position = sourceTabPositions.current.get(effectiveTab);
    if (
      position === undefined ||
      !sourceTabsRef.current ||
      sourceTabViewport.current <= 0 ||
      sourceTabContentWidth.current <= 0
    ) {
      return;
    }
    // Titles have different widths. Wait for native geometry and retry when
    // content grows, rather than scrolling to an estimated index before layout.
    const x = Math.max(
      0,
      Math.min(
        position,
        sourceTabContentWidth.current - sourceTabViewport.current,
      ),
    );
    const alignment = `${effectiveTab}:${x}`;
    if (lastSourceAlignment.current === alignment) return;
    lastSourceAlignment.current = alignment;
    sourceTabsRef.current.scrollTo({ x, animated: true });
  }, [effectiveTab]);

  useEffect(() => {
    lastSourceAlignment.current = null;
    alignSelectedSource();
  }, [alignSelectedSource, selectedWord, hasMultipleDictionaryTabs]);

  if (!selectedWord) return null;

  const renderSourceTab = (
    tab: DictionaryDisplayTab,
    key: string,
    balanced = false,
  ) => (
    <TouchableOpacity
      key={key}
      accessible={!key.endsWith(":loop")}
      accessibilityElementsHidden={key.endsWith(":loop")}
      accessibilityRole="tab"
      accessibilityState={{ selected: effectiveTab === tab.key }}
      importantForAccessibility={
        key.endsWith(":loop") ? "no-hide-descendants" : "auto"
      }
      onPress={() => onTabChange(tab.key)}
      onLayout={
        balanced || key.endsWith(":loop")
          ? undefined
          : (event) => {
              const { x, width } = event.nativeEvent.layout;
              sourceTabPositions.current.set(tab.key, x);
              if (tab === dictionaryTabs[dictionaryTabs.length - 1]) {
                setSourceTabsWidth(x + width);
              }
              if (tab.key === effectiveTab) alignSelectedSource();
            }
      }
      className="py-3 px-2"
      style={[
        dictionaryTabStyles.tabUnderline,
        balanced
          ? dictionaryTabStyles.balancedTab
          : dictionaryTabStyles.sourceTab,
        effectiveTab === tab.key
          ? nativeWindFallbacks.primaryBottomBorder
          : nativeWindFallbacks.borderBottomTransparent,
        balanced && themedTabDividerStyles.sourceBoundary,
      ]}
    >
      <Text
        numberOfLines={1}
        className={`text-center text-xs font-bold uppercase tracking-wider ${
          effectiveTab === tab.key
            ? "text-action-primary-bg"
            : "text-text-muted"
        }`}
      >
        {tab.label}
      </Text>
    </TouchableOpacity>
  );

  const utilityTabStyle = hasMultipleDictionaryTabs
    ? dictionaryTabStyles.utilityTab
    : dictionaryTabStyles.balancedTab;

  return (
    <View
      accessibilityRole="tablist"
      className="border-b border-border mx-4"
      style={nativeWindFallbacks.borderBottomDefault}
    >
      <View
        className="flex-row items-stretch"
        style={dictionaryTabStyles.tabRow}
      >
        {hasMultipleDictionaryTabs ? (
          <ScrollView
            ref={sourceTabsRef}
            horizontal
            showsHorizontalScrollIndicator={false}
            style={[
              dictionaryTabStyles.sourceTabs,
              themedTabDividerStyles.sourceBoundary,
            ]}
            contentContainerStyle={dictionaryTabStyles.sourceTabsContent}
            onLayout={(event) => {
              sourceTabViewport.current = event.nativeEvent.layout.width;
              setSourceViewportWidth(sourceTabViewport.current);
              alignSelectedSource();
            }}
            onContentSizeChange={(width) => {
              sourceTabContentWidth.current = width;
              alignSelectedSource();
            }}
          >
            {loopedDictionaryTabs.map((tab, index) =>
              renderSourceTab(
                tab,
                index === dictionaryTabs.length ? `${tab.key}:loop` : tab.key,
              ),
            )}
          </ScrollView>
        ) : singleDictionaryTab ? (
          renderSourceTab(singleDictionaryTab, singleDictionaryTab.key, true)
        ) : null}
        {!localOnly && usagesCount > 0 ? (
          <TouchableOpacity
            accessibilityRole="tab"
            accessibilityState={{
              selected: effectiveTab === "USAGES",
            }}
            onPress={() => onTabChange("USAGES")}
            className="py-3 px-2"
            style={[
              dictionaryTabStyles.tabUnderline,
              utilityTabStyle,
              effectiveTab === "USAGES"
                ? nativeWindFallbacks.primaryBottomBorder
                : nativeWindFallbacks.borderBottomTransparent,
            ]}
          >
            <Text
              className={`text-center text-[10px] font-bold uppercase tracking-wider ${
                effectiveTab === "USAGES"
                  ? "text-action-primary-bg"
                  : "text-text-muted"
              }`}
            >
              {t("dictionary:tabs.usages", {
                formattedCount: formatter.formatNumber(usagesCount),
              })}
            </Text>
          </TouchableOpacity>
        ) : null}
        <TouchableOpacity
          accessibilityRole="tab"
          disabled={localOnly}
          accessibilityState={{
            selected: effectiveTab === "HISTORY",
            disabled: localOnly,
          }}
          onPress={() => onTabChange("HISTORY")}
          className="py-3 px-2"
          style={[
            dictionaryTabStyles.tabUnderline,
            utilityTabStyle,
            effectiveTab === "HISTORY"
              ? nativeWindFallbacks.primaryBottomBorder
              : nativeWindFallbacks.borderBottomTransparent,
          ]}
        >
          <Text
            className={`text-center text-[10px] font-bold uppercase tracking-wider ${
              effectiveTab === "HISTORY"
                ? "text-action-primary-bg"
                : "text-text-muted"
            }`}
          >
            {t("dictionary:tabs.history", {
              formattedCount: formatter.formatNumber(historyCount),
            })}
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );
});

export const DictionaryBodySection = memo(function DictionaryBodySection({
  dictionaryState,
  effectiveTab,
  selectedWord,
  dictionaryTabs,
  history,
  groupedUsages,
  isHistoryLoading,
  isUsagesLoading,
  isInspecting,
  onLookupTerm,
  onRetryDictionary,
  onClose,
  onBeforeExpose,
  disclosureIdentity,
  active = true,
}: {
  dictionaryState?: "ready" | "unconfigured" | "invalid" | "unavailable";
  effectiveTab: ActiveTab;
  selectedWord: string | null;
  dictionaryTabs: DictionaryDisplayTab[];
  history: VocabularyContextItem[];
  groupedUsages: VocabularyUsageGroup[];
  isHistoryLoading: boolean;
  isUsagesLoading: boolean;
  isInspecting: boolean;
  onLookupTerm?: (term: string, origin?: LookupOrigin) => void;
  onRetryDictionary?: () => void;
  onClose?: () => void;
  onBeforeExpose?: (eventId: string) => Promise<boolean>;
  disclosureIdentity?: string;
  active?: boolean;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const dictionaryUnavailable = Boolean(
    dictionaryState && dictionaryState !== "ready",
  );

  return (
    <>
      {dictionaryTabs.length > 0 && (
        <View className="mx-4 mt-4">
          {dictionaryTabs.map((tab) =>
            effectiveTab === tab.key ? (
              tab.entries.length > 0 ? (
                <ReviewHelpDisclosure
                  key={tab.key}
                  identity={JSON.stringify([
                    disclosureIdentity ?? selectedWord,
                    "dictionary",
                    tab.key,
                    tab.payload?.revision,
                    tab.entries,
                  ])}
                  available={active}
                  onExpose={onBeforeExpose}
                >
                  <DictionaryResults
                    word={selectedWord || ""}
                    source={tab.label}
                    entries={tab.entries}
                    onLookupTerm={onLookupTerm}
                  />
                </ReviewHelpDisclosure>
              ) : (
                <View key={tab.key}>
                  <Text
                    accessibilityLiveRegion="polite"
                    style={{ color: colors.text.secondary }}
                  >
                    {t(
                      tab.payload?.status === "pending"
                        ? "dictionary:status.preparing"
                        : tab.payload?.status === "not-found"
                          ? "dictionary:notFound.title"
                          : "dictionary:linked.sourceUnavailable",
                    )}
                  </Text>
                  {tab.payload?.status !== "pending" &&
                    tab.payload?.status !== "not-found" &&
                    onRetryDictionary && (
                      <RetryIconButton
                        onPress={onRetryDictionary}
                        accessibilityLabel={t("common:actions.retry")}
                      />
                    )}
                  {tab.payload?.source?.origin === "device" &&
                    tab.payload?.status !== "pending" && (
                      <Pressable
                        accessibilityRole="button"
                        style={{ padding: 12 }}
                        onPress={() => {
                          onClose?.();
                          router.push("/settings/device-dictionaries");
                        }}
                      >
                        <Text style={{ color: colors.action.primaryBg }}>
                          {t("common:actions.openSettings")}
                        </Text>
                      </Pressable>
                    )}
                </View>
              )
            ) : null,
          )}
        </View>
      )}

      {effectiveTab === "USAGES" && (
        <VocabularyContextSection
          activeTab="USAGES"
          selectedWord={selectedWord}
          history={history}
          groupedUsages={groupedUsages}
          isHistoryLoading={isHistoryLoading}
          isUsagesLoading={isUsagesLoading}
        />
      )}

      {effectiveTab === "HISTORY" && (
        <VocabularyContextSection
          activeTab="HISTORY"
          selectedWord={selectedWord}
          history={history}
          groupedUsages={groupedUsages}
          isHistoryLoading={isHistoryLoading}
          isUsagesLoading={isUsagesLoading}
        />
      )}

      {dictionaryUnavailable &&
        dictionaryState !== "unavailable" &&
        !isInspecting &&
        effectiveTab !== "USAGES" &&
        effectiveTab !== "HISTORY" && (
          <View className="mx-4 mt-4 items-center py-8">
            <BookOpen size={32} color={colors.text.muted} />
            <Text className="mt-4 text-lg font-serif text-text-secondary">
              {t("dictionary:unavailable.title")}
            </Text>
            <Text className="mt-2 max-w-[280px] text-center text-xs leading-5 text-text-muted">
              {t("dictionary:unavailable.description")}
            </Text>
          </View>
        )}
    </>
  );
});

export function DictionaryLookupSheet({
  style,
  ...props
}: ComponentProps<typeof Reanimated.View>) {
  const { nativeWindFallbacks } = useMobileTheme();
  return (
    <Reanimated.View
      {...props}
      className="bg-surface-raised rounded-t-3xl p-0 border-t border-border shadow-2xl"
      style={[
        nativeWindFallbacks.borderTopDefault,
        { height: "85%", zIndex: 1 },
        style,
      ]}
    />
  );
}

export function DictionaryLookupDragHandle({
  compact = false,
}: {
  compact?: boolean;
}) {
  const { colors } = useMobileTheme();
  return (
    <View
      style={{
        height: compact ? 12 : 24,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <View
        style={{
          width: 42,
          height: 4,
          borderRadius: 999,
          backgroundColor: colors.action.secondaryBg,
        }}
      />
    </View>
  );
}

interface SentenceDictionaryModalProps {
  visible: boolean;
  sentence: string;
  sentenceHelp: ReturnType<typeof useSentenceHelp>;
  onClose: () => void;
}

export function DictionaryModal(
  props: DictionaryModalProps | SentenceDictionaryModalProps,
) {
  // Match the lexical popup's presentation without mounting lexical owners.
  if ("sentenceHelp" in props) {
    return (
      <DictionaryNativeModal visible={props.visible} onClose={props.onClose}>
        {(sheetMotion) => (
          <SentenceDictionaryModalContent
            {...props}
            sheetMotion={sheetMotion}
            onClose={sheetMotion.close}
          />
        )}
      </DictionaryNativeModal>
    );
  }
  return <LexicalDictionaryModal {...props} />;
}

// The lexical body is keyed by the lookup (including visibility). Keep
// keyboard geometry with the native presentation across those resets.
const DictionaryKeyboard = React.createContext<ReturnType<
  typeof useIOSKeyboardInset
> | null>(null);

function DictionaryKeyboardBoundary({
  motion,
  children,
}: {
  motion: ReturnType<typeof useModalSheetMotion>;
  children: React.ReactNode;
}) {
  const frame = useModalFrame();
  const keyboard = useIOSKeyboardInset(
    motion.presented,
    frame,
    !motion.backdropVisible,
  );
  return (
    <DictionaryKeyboard.Provider value={keyboard}>
      {children}
    </DictionaryKeyboard.Provider>
  );
}

function DictionaryNativeModal({
  visible,
  onClose,
  children,
}: {
  visible: boolean;
  onClose: () => void;
  children: (motion: ReturnType<typeof useModalSheetMotion>) => React.ReactNode;
}) {
  const { height } = useWindowDimensions();
  const ModalBounds = Platform.OS === "ios" ? SafeAreaProvider : View;
  const sheetMotion = useModalSheetMotion(
    visible,
    () => {
      if (Platform.OS === "ios") Keyboard.dismiss();
      onClose();
    },
    height,
    true,
  );
  return (
    <Modal
      supportedOrientations={modalSupportedOrientations}
      animationType="none"
      transparent
      visible={sheetMotion.presented}
      onRequestClose={sheetMotion.close}
    >
      <GestureHandlerRootView style={{ flex: 1 }}>
        <ModalBounds style={{ flex: 1 }}>
          <DictionaryKeyboardBoundary motion={sheetMotion}>
            {children(sheetMotion)}
          </DictionaryKeyboardBoundary>
        </ModalBounds>
      </GestureHandlerRootView>
    </Modal>
  );
}

function LexicalDictionaryModal(props: DictionaryModalProps) {
  const cache = getMobileClientCache();
  const admission = useSyncExternalStore(
    useCallback((listener) => cache.subscribe(listener), [cache]),
    useCallback(() => cache.getAdmission(), [cache]),
  );
  const { locale } = useI18n();
  const pronunciationOwner = useMemo(
    () => ({ denied: false }),
    [
      admission.scope,
      admission.epoch,
      props.lookupSourceMeta?.sourceType,
      props.lookupSourceMeta?.sourceId,
    ],
  );
  const lookupKey = JSON.stringify([
    admission.scope,
    admission.epoch,
    locale,
    getDictionaryModalResetToken(props),
    props.lookupSourceMeta?.sourceType,
    props.lookupSourceMeta?.sourceId,
    props.contextualLookupSessionKey,
  ]);
  // Retain the native Modal and pronunciation owner across lexical lookups;
  // only the keyed content owns retained bodies and secondary reads.
  return (
    <DictionaryNativeModal visible={props.visible} onClose={props.onClose}>
      {(sheetMotion) => (
        <DictionaryModalContent
          key={lookupKey}
          {...props}
          pronunciationOwner={pronunciationOwner}
          sheetMotion={sheetMotion}
          onClose={sheetMotion.close}
        />
      )}
    </DictionaryNativeModal>
  );
}

function DictionaryModalContent({
  visible,
  onClose,
  onMeaningExposure,
  meaningExposureKey,
  inspectorData,
  contextExplanation,
  explanationResponseId,
  explanationStore,
  isInspecting,
  onRetryDictionary,
  isExplaining,
  selectedWord,
  explainStyle,
  onExplainStyle,
  onMarkAsKnown,
  onAddToReview,
  showVocabularyActions = true,
  autoPronounce = false,
  onPronunciationStarted,
  onLookupInteraction,
  onLookupTerm,
  onUserActivity,
  currentSentenceContext,
  lookupSourceMeta,
  contextualLookupSessionKey = null,
  conversation,
  sheetMotion,
  pronunciationOwner,
}: DictionaryModalProps & {
  pronunciationOwner: { denied: boolean };
  sheetMotion: ReturnType<typeof useModalSheetMotion>;
}) {
  const { t, formatter, locale } = useI18n();
  const { colors } = useMobileTheme();
  const localOnly = inspectorData?.lookupPolicy === "local-only";
  const learningLanguage: LearningLanguage =
    inspectorData?.learningLanguage ?? DEFAULT_LEARNING_LANGUAGE;
  const disclosureIdentity = JSON.stringify([
    meaningExposureKey,
    contextualLookupSessionKey,
    selectedWord,
    currentSentenceContext,
    visible,
  ]);
  const beforeMeaning = useCallback(
    (eventId: string) =>
      onMeaningExposure && selectedWord && visible
        ? onMeaningExposure(
            selectedWord,
            currentSentenceContext,
            "full_meaning",
            eventId,
          )
        : Promise.resolve(false),
    [onMeaningExposure, selectedWord, currentSentenceContext, visible],
  );
  const beforeFollowUp = useCallback(
    (eventId: string) =>
      onMeaningExposure && selectedWord && visible
        ? onMeaningExposure(
            selectedWord,
            currentSentenceContext,
            "follow_up",
            eventId,
          )
        : Promise.resolve(false),
    [onMeaningExposure, selectedWord, currentSentenceContext, visible],
  );
  const lookupPronunciationSource = useSettingsStore(
    (state) => state.lookupPronunciationSource,
  );
  const lookupPronunciationServerProvider = useSettingsStore(
    (state) => state.lookupPronunciationServerProvider,
  );
  const [history, setHistory] = useState<VocabularyContextItem[]>([]);
  const [usages, setUsages] = useState<VocabularyContextItem[]>([]);
  const [isHistoryLoading, setIsHistoryLoading] = useState(() =>
    Boolean(visible && selectedWord && !localOnly),
  );
  const [isUsagesLoading, setIsUsagesLoading] = useState(() =>
    Boolean(visible && selectedWord && !localOnly),
  );
  const showUsagesTab = !localOnly && usages.length > 0;
  const dictionaryReadFailed =
    !isInspecting && inspectorData?.dictionaryState === "unavailable";
  const reportDictionaryReadFailure = Boolean(
    visible && selectedWord && dictionaryReadFailed,
  );
  useEffect(() => {
    if (!reportDictionaryReadFailure) return;
    const id = showNativeNotice({
      message: message("dictionary:cache.readFailed"),
    });
    return () => dismissNativeNotice(id);
  }, [reportDictionaryReadFailure]);
  const showDictionaryFallback =
    isInspecting ||
    localOnly ||
    (!showUsagesTab &&
      history.length === 0 &&
      (inspectorData?.dictionaryState === "unconfigured" ||
        inspectorData?.dictionaryState === "invalid"));
  const [dictionaryScrollOffsets] = useState(() => new Map<string, number>());
  // A pending source may prove to be a miss. Don't publish its tab until it
  // has a result or an actionable failure.
  const dictionaryTabs = useMemo<DictionaryDisplayTab[]>(() => {
    return (inspectorData?.sources || [])
      .filter(
        (source: any) =>
          source?.found ||
          ["unavailable", "error"].includes(source?.status || ""),
      )
      .map((source: any, index: number) => ({
        key: `source:${source.sourceId || source.displayName || index}`,
        label:
          source.displayName ||
          source.sourceId ||
          t("dictionary:sources.numbered", {
            formattedNumber: formatter.formatNumber(index + 1),
          }),
        entries: source.entries || (source.entry ? [source.entry] : []),
        payload: source,
      }))
      .filter(
        (tab: DictionaryDisplayTab) =>
          tab.entries.length > 0 ||
          tab.payload?.source?.origin === "device" ||
          Boolean(tab.payload?.status),
      );
  }, [formatter, inspectorData, locale, t]);
  const validTabs = useMemo(
    () => [
      ...(dictionaryTabs.length
        ? [...dictionaryTabs]
            .sort(
              (a, b) =>
                Number(
                  b.payload?.sourceId === inspectorData?.preferredSourceId,
                ) -
                Number(
                  a.payload?.sourceId === inspectorData?.preferredSourceId,
                ),
            )
            .map((tab) => tab.key)
        : showDictionaryFallback
          ? ["source:dictionary"]
          : []),
      ...(showUsagesTab ? ["USAGES"] : []),
      "HISTORY",
    ],
    [
      dictionaryTabs,
      inspectorData?.preferredSourceId,
      showDictionaryFallback,
      showUsagesTab,
    ],
  );
  const {
    activeTab: effectiveTab,
    retainedTabs,
    selectTab,
  } = useDictionaryTabs(validTabs);
  const activeDictionarySource = dictionaryTabs.find(
    (tab) => tab.key === effectiveTab,
  )?.payload;
  const htmlActive =
    visible &&
    activeDictionarySource?.body?.kind === "html" &&
    activeDictionarySource?.source?.origin === "device";
  const scrollViewRef = useAnimatedRef<ScrollView>();
  // Older iOS clients without the native section view still use the
  // UI-thread follower rather than rebuilding sticky interpolation in JS.
  const TabSection = PinnedSection ?? Reanimated.View;
  const followScroll = Platform.OS === "ios" && !PinnedSection;
  const nativeScrollY = useScrollOffset(followScroll ? scrollViewRef : null);
  const explanationRef = useAnimatedRef<View>();
  const tabsTop = useSharedValue(0);
  const stickyStyle = useAnimatedStyle(() => {
    const y = nativeScrollY.value;
    const fallback = tabsTop.value;
    // The explanation is the sole sibling above the strip. Measure that
    // untransformed view alongside the UI-thread scroll event; JS onLayout
    // can still describe the other display during rotation.
    const top =
      y > 0 && explanationRef()
        ? (measure(explanationRef)?.height ?? fallback)
        : fallback;
    return { transform: [{ translateY: Math.max(0, y - top) }] };
  });
  const [contentHeight, setContentHeight] = useState(0);
  const [tabsHeight, setTabsHeight] = useState(0);
  const conversationAnchorYRef = useRef<number | null>(null);
  const latestUserRelativeYRef = useRef<number | null>(null);
  const pendingLatestUserScrollRef = useRef(false);
  const scrollY = useRef(0);
  const explanationHeight = useRef(0);
  // A tall viewport may have insufficient scroll range to keep a definition
  // at the top. A native clamp isn't a change of the user's reading intent.
  const definitionOffset = useRef<SectionPosition | null>(null);
  const [section, setSection] = useState<SectionPosition | null>(null);
  const saveDefinition = useCallback((position: SectionPosition | null) => {
    definitionOffset.current = position;
    if (ReadingAnchor) setSection(position);
  }, []);
  const definitionMomentum = useRef(false);
  const latestScrollTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const dictionaryViewport = useRef({ width: 0, height: 0 });
  const dictionaryContentHeight = useRef(0);
  const tabScrollOffsets = useRef(new Map<string, number>());
  const pendingTabScroll = useRef<{ tab: string; y: number } | null>(null);
  const onLookupTermRef = useRef(onLookupTerm);
  useLayoutEffect(() => {
    onLookupTermRef.current = onLookupTerm;
  }, [onLookupTerm]);
  const handleLookupTerm = useCallback(
    (term: string, origin?: LookupOrigin) =>
      onLookupTermRef.current?.(term, origin),
    [],
  );
  const latestConversationUserMessageId = conversation?.data.messages
    .slice()
    .reverse()
    .find((message) => message.role === "user")?.id;
  const previousConversationStateRef = useRef({
    sessionKey: contextualLookupSessionKey,
    latestUserMessageId: latestConversationUserMessageId,
  });
  const cancelScrollRestoration = useCallback(() => {
    saveDefinition(null);
    definitionMomentum.current = false;
    pendingTabScroll.current = null;
    pendingLatestUserScrollRef.current = false;
    clearTimeout(latestScrollTimer.current);
  }, []);
  const scrollToTop = useCallback(() => {
    cancelScrollRestoration();
    scrollViewRef.current?.scrollTo({ y: 0, animated: true });
  }, [cancelScrollRestoration]);

  const scrollToLatestUserTurn = useCallback(() => {
    const anchorY = conversationAnchorYRef.current;
    const relativeY = latestUserRelativeYRef.current;
    if (anchorY === null || relativeY === null) {
      pendingLatestUserScrollRef.current = true;
      return;
    }

    pendingLatestUserScrollRef.current = false;
    saveDefinition(null);
    scrollViewRef.current?.scrollTo({
      y: Math.max(0, anchorY + relativeY),
      animated: true,
    });
  }, []);

  const handleConversationAnchorLayout = useCallback(
    (event: LayoutChangeEvent) => {
      conversationAnchorYRef.current = event.nativeEvent.layout.y;
      if (pendingLatestUserScrollRef.current) {
        scrollToLatestUserTurn();
      }
    },
    [scrollToLatestUserTurn],
  );

  const handleLatestUserLayout = useCallback(
    (relativeY: number | null) => {
      latestUserRelativeYRef.current = relativeY;
      if (relativeY !== null && pendingLatestUserScrollRef.current) {
        scrollToLatestUserTurn();
      }
    },
    [scrollToLatestUserTurn],
  );

  useEffect(() => {
    const previous = previousConversationStateRef.current;
    const sessionChanged = previous.sessionKey !== contextualLookupSessionKey;
    const shouldScroll =
      !sessionChanged &&
      Boolean(latestConversationUserMessageId) &&
      latestConversationUserMessageId !== previous.latestUserMessageId;
    previousConversationStateRef.current = {
      sessionKey: contextualLookupSessionKey,
      latestUserMessageId: latestConversationUserMessageId,
    };
    if (sessionChanged) {
      latestUserRelativeYRef.current = null;
      pendingLatestUserScrollRef.current = false;
    }
    if (!shouldScroll) return;

    latestScrollTimer.current = setTimeout(scrollToLatestUserTurn, 0);
    return () => clearTimeout(latestScrollTimer.current);
  }, [
    contextualLookupSessionKey,
    latestConversationUserMessageId,
    scrollToLatestUserTurn,
  ]);

  const handleTabChange = useCallback(
    (tab: ActiveTab) => {
      onUserActivity?.();
      if (tab === effectiveTab) return;
      saveDefinition(null);
      tabScrollOffsets.current.set(
        effectiveTab,
        pendingTabScroll.current?.tab === effectiveTab
          ? pendingTabScroll.current.y
          : scrollY.current,
      );
      pendingTabScroll.current = {
        tab,
        y: tabScrollOffsets.current.get(tab) ?? scrollY.current,
      };
      selectTab(tab);
      onLookupInteraction?.({
        type: "section_viewed",
        section:
          tab === "USAGES"
            ? "usages"
            : tab === "HISTORY"
              ? "history"
              : "dictionary",
      });
    },
    [effectiveTab, onLookupInteraction, onUserActivity, selectTab],
  );

  const lookupSourceKey = useMemo(
    () =>
      `${learningLanguage}::${lookupSourceMeta?.sourceType || ""}::${lookupSourceMeta?.sourceId || ""}`,
    [
      learningLanguage,
      lookupSourceMeta?.sourceId,
      lookupSourceMeta?.sourceType,
    ],
  );

  const resetToken = useMemo(() => {
    const baseToken = getDictionaryModalResetToken({
      visible,
      selectedWord,
      currentSentenceContext,
    });
    return `${baseToken}::${lookupSourceKey}`;
  }, [visible, selectedWord, currentSentenceContext, lookupSourceKey]);
  const pronunciation = useLookupPronunciation({
    learningLanguage: inspectorData ? learningLanguage : null,
    automaticOwner: pronunciationOwner,
    text: selectedWord,
    enabled: visible && !localOnly,
    scopeKey: `${resetToken}::${contextualLookupSessionKey}`,
    autoPronounce,
    onStarted: onPronunciationStarted,
    source: lookupPronunciationSource,
    serverProvider: lookupPronunciationServerProvider,
  });
  const pronunciationFailed = visible && !localOnly && pronunciation.failed;
  const pronunciationFailure = pronunciation.failureDescriptor;
  useEffect(() => {
    if (!pronunciationFailed) return;
    const id = showNativeNotice({
      message:
        pronunciationFailure ??
        message("reading:feedback.audioUnavailableTitle"),
      tone: "warning",
      singleLine: true,
    });
    return () => dismissNativeNotice(id);
  }, [pronunciationFailed, pronunciationFailure]);

  useEffect(() => {
    if (!visible) {
      return;
    }

    saveDefinition(null);
    const resetScrollPosition = () => {
      scrollViewRef.current?.scrollTo({ y: 0, animated: false });
    };

    if (typeof requestAnimationFrame === "function") {
      const frameId = requestAnimationFrame(resetScrollPosition);
      return () => cancelAnimationFrame(frameId);
    }

    resetScrollPosition();
  }, [resetToken, visible]);

  const restoreTabScroll = useCallback(() => {
    const pending = pendingTabScroll.current;
    if (!pending || pending.tab !== effectiveTab) return;
    pendingTabScroll.current = null;
    scrollY.current = pending.y;
    scrollViewRef.current?.scrollTo({ y: pending.y, animated: false });
  }, [effectiveTab]);
  useLayoutEffect(() => {
    for (const tab of tabScrollOffsets.current.keys()) {
      if (!retainedTabs.includes(tab)) tabScrollOffsets.current.delete(tab);
    }
    const frame = requestAnimationFrame(restoreTabScroll);
    return () => cancelAnimationFrame(frame);
  }, [retainedTabs, restoreTabScroll]);
  const restoreFrame = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (restoreFrame.current !== null)
        cancelAnimationFrame(restoreFrame.current);
    },
    [],
  );
  const restoreDefinition = useCallback(() => {
    const saved = definitionOffset.current;
    if (ReadingAnchor || !saved || pendingTabScroll.current) return;
    // A single fold changes the explanation, viewport and body in separate
    // layout events. Read them together after the mount, not while UIKit
    // can still clamp the old content. A drag or tab change retires saved.
    if (restoreFrame.current !== null)
      cancelAnimationFrame(restoreFrame.current);
    restoreFrame.current = requestAnimationFrame(() => {
      restoreFrame.current = null;
      if (definitionOffset.current !== saved || pendingTabScroll.current)
        return;
      const viewport = dictionaryViewport.current;
      const limit = dictionaryContentHeight.current - viewport.height;
      const body = dictionaryContentHeight.current - explanationHeight.current;
      if (limit <= 0 || body <= 0) return;
      const scale =
        viewport.width !== saved.width && saved.body > 0
          ? body / saved.body
          : 1;
      const y = Math.min(limit, explanationHeight.current + saved.y * scale);
      scrollViewRef.current?.scrollTo({ y, animated: false });
    });
  }, []);
  const handleExplanationLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const next = event.nativeEvent.layout.height;
      const previous = explanationHeight.current;
      explanationHeight.current = next;
      const delta = next - previous;
      if (previous <= 0 || Math.abs(delta) < 1) return;
      // Streaming text above the tabs must not pull a reader
      // back out of the dictionary. Offsets still in the explanation stay put.
      for (const [tab, y] of tabScrollOffsets.current) {
        if (y >= previous) tabScrollOffsets.current.set(tab, y + delta);
      }
      const pending = pendingTabScroll.current;
      if (pending && pending.y >= previous) pending.y += delta;
      if (Platform.OS === "ios") {
        restoreDefinition();
      } else if (scrollY.current >= previous) {
        scrollY.current += delta;
        scrollViewRef.current?.scrollTo({
          y: scrollY.current,
          animated: false,
        });
      }
    },
    [restoreDefinition],
  );
  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (event?.nativeEvent?.contentOffset)
        scrollY.current = event.nativeEvent.contentOffset.y;
      onUserActivity?.();
    },
    [onUserActivity],
  );

  const rememberDefinition = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      handleScroll(event);
      if (Platform.OS !== "ios" || htmlActive) return;
      const offset = scrollY.current - explanationHeight.current;
      saveDefinition(
        offset >= 0
          ? {
              y: offset,
              width: event.nativeEvent.layoutMeasurement.width,
              body:
                event.nativeEvent.contentSize.height -
                explanationHeight.current,
            }
          : null,
      );
    },
    [handleScroll, htmlActive, saveDefinition],
  );

  useEffect(() => {
    if (localOnly || !visible || !selectedWord) {
      setHistory([]);
      setUsages([]);
      setIsHistoryLoading(false);
      setIsUsagesLoading(false);
      return;
    }

    let cancelled = false;
    setHistory([]);
    setUsages([]);
    // Inspection/logging and the deliberate delay are part of acquisition too.
    // Keep selectable History pending until its actual read settles.
    setIsHistoryLoading(true);
    setIsUsagesLoading(true);

    // Cached definitions are visible already; don't race the lookup log write.
    if (isInspecting) return;

    const timerId = setTimeout(() => {
      if (cancelled) return;

      vocabularyApi
        .getContexts(selectedWord, { learningLanguage, limit: 30 })
        .then((items) => {
          if (!cancelled && Array.isArray(items)) {
            setHistory(items as VocabularyContextItem[]);
          }
        })
        .catch((error) => {
          reportMobileActionFailure(error, {
            operation: "dictionary.lookup_history.load",
            severity: "warning",
          });
        })
        .finally(() => {
          if (!cancelled) setIsHistoryLoading(false);
        });

      const usageScopeOptions =
        lookupSourceMeta?.sourceType === "epub" && lookupSourceMeta.sourceId
          ? {
              sourceType: "epub",
              sourceId: lookupSourceMeta.sourceId,
              scope: "current_book" as const,
            }
          : {};

      vocabularyApi
        .getUsages(selectedWord, {
          learningLanguage,
          limit: 10,
          excludeSentence: currentSentenceContext || undefined,
          ...usageScopeOptions,
        })
        .then((items) => {
          if (!cancelled && Array.isArray(items)) {
            setUsages(items as VocabularyContextItem[]);
          }
        })
        .catch((error) => {
          reportMobileActionFailure(error, {
            operation: "dictionary.word_usages.load",
            severity: "warning",
          });
        })
        .finally(() => {
          if (!cancelled) setIsUsagesLoading(false);
        });
    }, SECONDARY_LOOKUP_DELAY_MS);

    return () => {
      cancelled = true;
      clearTimeout(timerId);
    };
  }, [
    currentSentenceContext,
    learningLanguage,
    lookupSourceKey,
    lookupSourceMeta?.sourceId,
    lookupSourceMeta?.sourceType,
    selectedWord,
    visible,
    isInspecting,
    localOnly,
  ]);

  const groupedUsages = useMemo(
    () => groupVocabularyUsagesBySource(usages),
    [usages],
  );

  const phraseAccess = useAiFeaturePermission(
    "phrase",
    Boolean(visible && !localOnly && currentSentenceContext),
  );
  const explanationContent = (
    <>
      {!localOnly &&
      !phraseAccess.allowed &&
      currentSentenceContext &&
      !contextExplanation &&
      !isExplaining ? (
        <View style={{ marginHorizontal: 16, marginVertical: 10 }}>
          <SettingsActionButton
            variant="primary"
            label={t("settings:aiConsent.explain")}
            onPress={() => void phraseAccess.request()}
          />
        </View>
      ) : null}
      {!localOnly && (
        <DictionaryExplanationSection
          onBeforeExpose={onMeaningExposure ? beforeMeaning : undefined}
          contextExplanation={contextExplanation}
          explanationResponseId={explanationResponseId}
          explanationStore={explanationStore}
          isExplaining={isExplaining}
          selectedWord={selectedWord}
          explainStyle={explainStyle}
          onExplainStyle={onExplainStyle}
          onScrollToTop={scrollToTop}
          revealKey={JSON.stringify([
            disclosureIdentity,
            "explanation",
            explanationResponseId,
          ])}
        />
      )}

      {conversation ? (
        <View
          testID="dictionary-conversation-scroll-anchor"
          onLayout={handleConversationAnchorLayout}
        >
          <DictionaryConversationSection
            conversation={conversation}
            onBeforeResponse={onMeaningExposure ? beforeFollowUp : undefined}
            disclosureIdentity={disclosureIdentity}
            onLatestUserLayout={handleLatestUserLayout}
          />
        </View>
      ) : null}
    </>
  );

  return (
    <DictionaryModalFrame
      visible={visible}
      onClose={onClose}
      sheetMotion={sheetMotion}
      onUserActivity={onUserActivity}
      header={
        <DictionaryModalHeader
          selectedWord={inspectorData?.word || selectedWord}
          pronunciationText={selectedWord}
          allowPronunciation={!localOnly && pronunciation.hasVoice}
          isPlaying={pronunciation.isPlaying}
          preparationStatus={pronunciation.preparationStatus}
          onPlayAudio={() => pronunciation.play()}
          onRetryDictionary={
            dictionaryReadFailed ? onRetryDictionary : undefined
          }
          onPronunciationRequested={() =>
            onLookupInteraction?.({ type: "pronunciation_requested" })
          }
          reviewAction={
            visible &&
            showVocabularyActions &&
            selectedWord &&
            onAddToReview ? (
              <DictionaryReviewToggle
                learningLanguage={learningLanguage}
                term={selectedWord}
                markKnownOnly={showVocabularyActions === "mark-known"}
                onAddToReview={onAddToReview}
                onMarkAsKnown={onMarkAsKnown}
              />
            ) : null
          }
        />
      }
    >
      {/* One scrolling flow for every source. The tabs become sticky only
            after the explanation has scrolled away. Keep a native HTML page
            viewport-sized, never publisher-document-sized, and attached while
            it is below the fold so clipping cannot retire its native lifetime. */}
      <ScrollView
        ref={scrollViewRef}
        testID="dictionary-modal-scroll"
        className="flex-1"
        style={{ minHeight: 0 }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
        removeClippedSubviews={false}
        stickyHeaderIndices={Platform.OS === "ios" ? undefined : [1]}
        contentContainerStyle={{ paddingBottom: htmlActive ? 0 : 20 }}
        onLayout={({ nativeEvent: { layout } }) => {
          dictionaryViewport.current = layout;
          setContentHeight(layout.height);
          restoreDefinition();
        }}
        onScroll={handleScroll}
        onScrollBeginDrag={cancelScrollRestoration}
        onScrollToTop={cancelScrollRestoration}
        onScrollEndDrag={rememberDefinition}
        onMomentumScrollBegin={() => {
          definitionMomentum.current = true;
        }}
        onMomentumScrollEnd={(event) => {
          // Fabric also delivers end events for our nonanimated scrollTo.
          if (definitionMomentum.current) rememberDefinition(event);
          definitionMomentum.current = false;
        }}
        onContentSizeChange={(_, height) => {
          dictionaryContentHeight.current = height;
          restoreTabScroll();
          restoreDefinition();
        }}
        scrollEventThrottle={Platform.OS === "ios" ? 16 : 64}
      >
        <View
          ref={explanationRef}
          collapsable={false}
          testID="dictionary-explanation-flow"
          onLayout={handleExplanationLayout}
        >
          <ReflowBoundary />
          {explanationContent}
          {ReadingAnchor && section ? (
            <ReadingAnchor
              pointerEvents="none"
              section={section}
              style={{ position: "absolute", bottom: 0, width: 1, height: 1 }}
            />
          ) : null}
          <DictionaryLoadingState
            isVisible={
              isInspecting &&
              !inspectorData?.found &&
              !inspectorData?.sources?.length
            }
          />
        </View>
        <TabSection
          testID="dictionary-tabs-flow"
          onLayout={({ nativeEvent: { layout } }) => {
            if (followScroll) tabsTop.value = layout.y;
            setTabsHeight(layout.height);
            restoreDefinition();
          }}
          style={[
            { backgroundColor: colors.surface.raised, zIndex: 1 },
            followScroll && stickyStyle,
          ]}
        >
          <DictionaryTabBar
            selectedWord={selectedWord}
            dictionaryTabs={dictionaryTabs}
            effectiveTab={effectiveTab}
            usagesCount={usages.length}
            historyCount={history.length}
            onTabChange={handleTabChange}
            localOnly={localOnly}
          />
        </TabSection>

        {visible &&
          retainedTabs
            .filter(
              (tab) =>
                dictionaryTabs.find((source) => source.key === tab)?.payload
                  ?.body?.kind !== "html",
            )
            .map((tab) => (
              <View
                key={tab}
                testID={`dictionary-tab-body-${tab}`}
                style={
                  tab === effectiveTab
                    ? { minHeight: Math.max(0, contentHeight - tabsHeight) }
                    : hiddenTabStyle
                }
                pointerEvents={tab === effectiveTab ? "auto" : "none"}
                accessibilityElementsHidden={tab !== effectiveTab}
                importantForAccessibility={
                  tab === effectiveTab ? "auto" : "no-hide-descendants"
                }
              >
                <DictionaryBodySection
                  disclosureIdentity={disclosureIdentity}
                  onBeforeExpose={onMeaningExposure ? beforeMeaning : undefined}
                  active={tab === effectiveTab}
                  dictionaryState={inspectorData?.dictionaryState}
                  effectiveTab={tab}
                  selectedWord={selectedWord}
                  dictionaryTabs={dictionaryTabs}
                  history={tab === "HISTORY" ? history : EMPTY_CONTEXT_ITEMS}
                  groupedUsages={
                    tab === "USAGES" ? groupedUsages : EMPTY_USAGE_GROUPS
                  }
                  isHistoryLoading={tab === "HISTORY" && isHistoryLoading}
                  isUsagesLoading={tab === "USAGES" && isUsagesLoading}
                  isInspecting={isInspecting}
                  onLookupTerm={handleLookupTerm}
                  onRetryDictionary={onRetryDictionary}
                  onClose={onClose}
                />
              </View>
            ))}
        {htmlActive &&
          activeDictionarySource?.source?.origin === "device" &&
          activeDictionarySource.body?.kind === "html" &&
          activeDictionarySource.revision && (
            <View
              testID="dictionary-native-viewport"
              style={{ height: Math.max(1, contentHeight - tabsHeight) }}
            >
              <DeviceDictionaryBody
                key={`${activeDictionarySource.sourceId}:${activeDictionarySource.revision}:${inspectorData?.word}:${meaningExposureKey}`}
                onBeforeExpose={onMeaningExposure ? beforeMeaning : undefined}
                disclosureIdentity={disclosureIdentity}
                installationId={activeDictionarySource.source.installationId}
                revision={activeDictionarySource.revision}
                body={activeDictionarySource.body}
                query={inspectorData?.word || selectedWord || ""}
                onClose={onClose}
                scrollOffsets={dictionaryScrollOffsets}
              />
            </View>
          )}
      </ScrollView>

      {!localOnly && conversation && contextualLookupSessionKey ? (
        <DictionaryConversationComposer
          conversation={conversation}
          sessionKey={contextualLookupSessionKey}
        />
      ) : null}
    </DictionaryModalFrame>
  );
}

function DictionaryModalFrame({
  visible,
  onClose,
  onUserActivity,
  sheetMotion,
  header,
  children,
}: {
  visible: boolean;
  onClose: () => void;
  onUserActivity?: () => void;
  sheetMotion: ReturnType<typeof useModalSheetMotion>;
  header: React.ReactNode;
  children: React.ReactNode;
}) {
  const { colors } = useMobileTheme();
  const insets = useModalInsets();
  const frame = useModalFrame();
  const { inset: iosInset, hostStyle } = React.useContext(DictionaryKeyboard)!;
  const SheetHost =
    Platform.OS === "ios" ? Reanimated.View : KeyboardAvoidingView;
  const Sheet = Platform.OS === "ios" ? Reanimated.View : DictionaryLookupSheet;
  const SheetContent = Platform.OS === "ios" ? SafeAreaView : View;
  const [androidKeyboard, setAndroidKeyboard] = useState(false);
  const compactKeyboard = frame.height < 500 && iosInset > 0;
  // Keep the raised surface, clip and composer in one coordinate space.
  // The bottom of the sheet stays at the bottom of the window; only its
  // contents avoid the keyboard. A separately sized filler can lag a turn.
  const sheetHeight = frame.height;
  // Keep the word and its actions clear of the upper status stack, but
  // don't reserve a full-height strip beside the results and composer.
  const corner = modalStatusCorner(frame, insets);
  const sheetTop = Math.max(insets.top, corner);
  const restingBottom = Math.max(insets.bottom, 12);
  // Animate from the existing home-indicator gap. Removing a separate
  // spacer on focus drops the composer into the first rising keyboard frame.
  const keyboardStyle = {
    ...hostStyle,
    paddingBottom: iosInset || restingBottom,
    marginTop: compactKeyboard
      ? sheetTop
      : Math.max(sheetTop, (sheetHeight - iosInset) * 0.15),
    transitionProperty: ["marginTop", "paddingBottom"] as (
      "marginTop" | "paddingBottom"
    )[],
  };
  useEffect(() => {
    if (Platform.OS !== "android") return;
    if (!visible) {
      setAndroidKeyboard(false);
      return;
    }
    const show = Keyboard.addListener("keyboardDidShow", () =>
      setAndroidKeyboard(true),
    );
    const hide = Keyboard.addListener("keyboardDidHide", () =>
      setAndroidKeyboard(false),
    );
    return () => {
      show.remove();
      hide.remove();
    };
  }, [visible]);

  // On Android, enable keyboard avoidance only while the IME is visible so
  // edge-to-edge navigation-bar insets cannot become stale bottom padding.
  return (
    <SheetHost
      testID="dictionary-modal-keyboard-avoiding"
      accessibilityViewIsModal
      className="flex-1 justify-end"
      {...(Platform.OS !== "ios"
        ? {
            behavior: "padding" as const,
            enabled: Platform.OS !== "android" || androidKeyboard,
          }
        : {})}
    >
      <Reanimated.View
        style={[StyleSheet.absoluteFill, sheetMotion.backdropStyle]}
        pointerEvents={sheetMotion.backdropVisible ? "auto" : "none"}
      >
        <Pressable
          testID="dictionary-modal-backdrop"
          pointerEvents={sheetMotion.backdropVisible ? "auto" : "none"}
          accessible={false}
          importantForAccessibility="no"
          onPress={onClose}
          style={[
            StyleSheet.absoluteFill,
            {
              backgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.28),
            },
          ]}
        />
      </Reanimated.View>
      <Sheet
        pointerEvents={sheetMotion.backdropVisible ? "auto" : "none"}
        accessibilityElementsHidden={!sheetMotion.backdropVisible}
        importantForAccessibility={
          sheetMotion.backdropVisible ? "auto" : "no-hide-descendants"
        }
        style={[
          Platform.OS === "ios" && { flex: 1, zIndex: 1 },
          Platform.OS === "ios" && keyboardStyle,
          sheetMotion.sheetStyle,
        ]}
        onTouchStart={onUserActivity}
      >
        {/* Fabric redraws nonuniform corners at the final width before UIKit
            finishes rotating. Paint one uniformly rounded layer that turns
            with the controls; extend its lower corners beyond the window. */}
        {Platform.OS === "ios" && (
          <View
            pointerEvents="none"
            className="rounded-3xl shadow-2xl"
            style={[
              StyleSheet.absoluteFill,
              {
                bottom: -Math.max(frame.width, frame.height),
                backgroundColor: colors.surface.raised,
              },
            ]}
          />
        )}
        <SheetContent
          style={{ flex: 1, overflow: "hidden" }}
          {...(Platform.OS === "ios"
            ? { edges: corner ? ([] as const) : (["left", "right"] as const) }
            : {})}
        >
          <GestureDetector gesture={sheetMotion.gesture}>
            <View
              testID="dictionary-modal-drag-area"
              accessible={false}
              importantForAccessibility="no"
              style={{ minHeight: Math.max(44, corner) }}
            >
              {/* The heading shares the drag target, so the visual handle slot
                can stay compact without shrinking the gesture hit area. */}
              <DictionaryLookupDragHandle compact={compactKeyboard} />
              <View style={corner ? insets.sidePadding : undefined}>
                {header}
              </View>
            </View>
          </GestureDetector>
          <CompactLookupKeyboardContext.Provider value={compactKeyboard}>
            {children}
          </CompactLookupKeyboardContext.Provider>
          {Platform.OS !== "ios" && (
            <View style={{ height: restingBottom, flexShrink: 0 }} />
          )}
        </SheetContent>
      </Sheet>
      {/* App-root notices are behind this native Modal's presentation layer. */}
      <NativeNoticeHost />
      {visible && <NativeDialogHost modal />}
    </SheetHost>
  );
}

function SentenceDictionaryModalContent({
  visible,
  sentence,
  sentenceHelp: help,
  onClose,
  sheetMotion,
}: SentenceDictionaryModalProps & {
  sheetMotion: ReturnType<typeof useModalSheetMotion>;
}) {
  const { t } = useI18n();
  const { colors, nativeWindFallbacks } = useMobileTheme();
  const scrollRef = useRef<ScrollView>(null);
  return (
    <DictionaryModalFrame
      visible={visible}
      onClose={onClose}
      sheetMotion={sheetMotion}
      header={
        <View
          className="flex-row items-center justify-between border-b border-border px-4 pb-2"
          style={nativeWindFallbacks.borderBottomDefault}
        >
          <Text
            accessibilityRole="header"
            className="text-base font-semibold text-text-primary"
          >
            {t("learning:reviewWorkspace.help")}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("common:actions.close")}
            onPress={onClose}
            style={dictionaryHeaderStyles.fixedAction}
          >
            <X size={20} color={colors.text.secondary} />
          </Pressable>
        </View>
      }
    >
      <ScrollView
        ref={scrollRef}
        testID="dictionary-modal-scroll"
        className="flex-1"
        style={{ minHeight: 0 }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: 20 }}
      >
        <Text
          selectable
          className="mx-4 mt-4 border-s-2 ps-3 text-base leading-7 text-text-primary"
          style={{ borderStartColor: colors.action.primaryBg }}
        >
          {sentence}
        </Text>
        <DictionaryExplanationSection
          contextExplanation={help.explanation}
          isExplaining={help.loading || (!help.explanation && help.gating)}
          fromStream={help.streamed}
          explainStyle={help.displayMode}
          onExplainStyle={(style) => void help.requestMode(style)}
          onScrollToTop={() =>
            scrollRef.current?.scrollTo({ y: 0, animated: true })
          }
          revealKey={`${help.sessionKey}:${help.displayMode}`}
        />
        {help.error ? (
          <ReadFailureRow
            message={t("learning:sentenceAssistance.errors.title")}
            retryAccessibilityLabel={t("common:actions.retry")}
            retrying={help.loading || help.gating}
            onRetry={() => void help.requestMode(help.mode)}
          />
        ) : null}
        {help.followUpEnabled ? (
          <DictionaryConversationSection conversation={help.conversation} />
        ) : null}
      </ScrollView>
      {help.followUpEnabled ? (
        <DictionaryConversationComposer
          conversation={help.conversation}
          sessionKey={help.sessionKey}
          placeholder={t("dictionary:conversation.askLabel")}
        />
      ) : null}
    </DictionaryModalFrame>
  );
}

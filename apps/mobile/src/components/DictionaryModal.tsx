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
  Bookmark,
  FileText,
  Image as ImageIcon,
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
import Reanimated from "react-native-reanimated";
import { useModalSheetMotion } from "./ui/useModalSheetMotion";
import { vocabularyApi } from "@lumoralingo/api";
import { useSettingsStore } from "@lumoralingo/store";
import { useI18n } from "@lumoralingo/i18n/react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  type ContextualLookupConversationViewModel,
  type LookupObservationDetail,
  type LookupOrigin,
  type useReviewSentenceHelp,
} from "@lumoralingo/shared";
import DictionaryResults from "./DictionaryResults";
import { ReviewHelpDisclosure } from "./ReviewHelpDisclosure";
import { router } from "expo-router";
import { DeviceDictionaryBody } from "./DeviceDictionaryBody";
import type { InspectorSourceData } from "@lumoralingo/shared";
import { DictionaryGeneratedImage } from "./DictionaryGeneratedImage";
import {
  DictionaryConversationComposer,
  DictionaryConversationSection,
} from "./DictionaryConversationSection";
import { SimpleMarkdown } from "./SimpleMarkdown";
import { NativeNoticeHost } from "./ui/NativeNoticeHost";
import { StreamingSimpleMarkdown } from "./StreamingSimpleMarkdown";
import { getDictionaryModalResetToken } from "./dictionaryModalState";
import { useDictionaryTabs } from "./useDictionaryTabs";
import { getMobileClientCache } from "../lib/mobileClientCache";
import {
  emphasizeVocabularyTermInMarkdown,
  getVocabularySourceDisplay,
  groupVocabularyUsagesBySource,
  type VocabularyContextItem,
  type VocabularyUsageGroup,
} from "./dictionaryContextItems";
import type { MobileExplanationStore } from "../contextualLookup/mobileExplanationStore";
import { rgbaToken } from "../styles/tokens";
import { reportMobileActionFailure } from "../utils/mobileActionFailure";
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

export function DictionaryReadFailure({ onRetry }: { onRetry: () => void }) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  return (
    <View
      accessibilityLiveRegion="polite"
      className="mx-4 mb-3 flex-row items-center justify-between gap-3 rounded-lg p-3"
      style={{ borderWidth: 1, borderColor: colors.border.default }}
    >
      <Text className="flex-1 text-sm text-text-secondary">
        {t("dictionary:cache.readFailed")}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("common:actions.retry")}
        onPress={onRetry}
        className="px-3 py-2"
      >
        <Text className="text-action-primary-bg">
          {t("common:actions.retry")}
        </Text>
      </Pressable>
    </View>
  );
}

const dictionaryTabStyles = StyleSheet.create({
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
  generatedImage: string | null;
  isGeneratingImage: boolean;
  imagePrompt: string | null;
  onExplainStyle: (style: string) => void;
  onGenerateImage: () => void;
  onMarkAsKnown: (word: string) => void;
  onAddToReview?: (word: string) => void;
  showVocabularyActions?: boolean;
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
}: {
  selectedWord: string | null;
  isPlaying: boolean;
  onPlayAudio: (text: string) => void;
  onPronunciationRequested?: () => void;
  allowPronunciation?: boolean;
  pronunciationText?: string | null;
  preparationStatus?: NanoPreparationStatus;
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
      className="flex-row items-center px-4 pb-3 border-b border-border"
      style={nativeWindFallbacks.borderBottomDefault}
    >
      <View className="flex-row items-center flex-1">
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
    </View>
  );
});

export const DictionaryExplanationSection = memo(
  function DictionaryExplanationSection({
    contextExplanation,
    explanationResponseId,
    explanationStore,
    isExplaining,
    generatedImage,
    isGeneratingImage,
    imagePrompt,
    selectedWord,
    explainStyle,
    onExplainStyle,
    onGenerateImage,
    onScrollToTop,
    revealKey,
    onBeforeExpose,
  }: {
    contextExplanation: string | null;
    explanationResponseId?: string | null;
    explanationStore?: MobileExplanationStore;
    isExplaining: boolean;
    generatedImage?: string | null;
    isGeneratingImage?: boolean;
    imagePrompt?: string | null;
    selectedWord?: string | null;
    explainStyle: string;
    onExplainStyle: (style: "simple" | "deep") => void;
    onGenerateImage?: () => void;
    onScrollToTop: () => void;
    revealKey?: string;
    onBeforeExpose?: (eventId: string) => Promise<boolean>;
  }) {
    const { t } = useI18n();
    const { colors, nativeWindFallbacks } = useMobileTheme();
    const themedDictionaryExplanationStyles = useThemedStyles(
      dictionaryExplanationStyles,
    );
    const streamedExplanation = useExplanationText(
      explanationStore,
      contextExplanation || "",
    );
    // A retained store may still hold the previous response while the owner
    // opens a cached result. Never admit those bytes under the new generation.
    const currentStream =
      !explanationResponseId ||
      explanationStore?.getResponseId() === explanationResponseId
        ? streamedExplanation
        : "";
    const displayedExplanation = currentStream || contextExplanation || "";

    if (!displayedExplanation && !isExplaining) {
      return null;
    }

    return (
      <ReviewHelpDisclosure
        identity={
          explanationResponseId ? (revealKey ?? explanationResponseId) : null
        }
        available={Boolean(displayedExplanation.trim() || generatedImage)}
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
              isStreaming={isExplaining}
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

          {(isGeneratingImage || generatedImage || imagePrompt) && (
            <View
              className="mt-4 pt-3 border-t border-action-primary-bg/20"
              style={nativeWindFallbacks.primaryTopBorder20}
            >
              <View className="flex-row items-center gap-2 mb-2">
                <ImageIcon size={12} color={colors.status.warning} />
                <Text className="text-status-warning-fg font-bold text-xs uppercase tracking-wider font-mono">
                  {t("dictionary:media.visualizationTitle")}
                </Text>
              </View>
              {isGeneratingImage ? (
                <View
                  className="flex-row items-center justify-center py-4 rounded"
                  style={nativeWindFallbacks.bgBase20}
                >
                  <Loader2
                    size={20}
                    color={colors.status.warning}
                    className="animate-spin"
                  />
                  <Text className="text-text-muted text-xs ml-2 uppercase tracking-widest font-mono">
                    {t("dictionary:status.generatingImage")}
                  </Text>
                </View>
              ) : generatedImage ? (
                <View
                  className="relative rounded overflow-hidden border border-border"
                  style={nativeWindFallbacks.borderDefault}
                >
                  <DictionaryGeneratedImage
                    imageUrl={generatedImage}
                    altText={t("dictionary:media.visualizationAlt", {
                      term:
                        selectedWord || t("dictionary:result.lookupFallback"),
                    })}
                  />
                </View>
              ) : imagePrompt ? (
                <TouchableOpacity
                  onPress={onGenerateImage}
                  className="py-2 bg-status-warning-fg/10 border border-status-warning-fg/30 rounded flex-row items-center justify-center gap-2"
                  style={nativeWindFallbacks.warningSoft}
                >
                  <ImageIcon size={12} color={colors.status.warning} />
                  <Text className="text-status-warning-fg text-xs font-bold uppercase tracking-wider font-mono">
                    {t("dictionary:actions.generateVisualization")}
                  </Text>
                </TouchableOpacity>
              ) : null}
            </View>
          )}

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
  const loopedDictionaryTabs = useMemo(
    () => getLoopedDictionaryTabs(dictionaryTabs),
    [dictionaryTabs],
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
              sourceTabPositions.current.set(
                tab.key,
                event.nativeEvent.layout.x,
              );
              if (tab.key === effectiveTab) alignSelectedSource();
            }
      }
      className={`py-3 px-2 ${
        effectiveTab === tab.key
          ? "border-b-2 border-action-primary-bg bg-action-primary-bg/5"
          : ""
      }`}
      style={[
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
            className={`py-3 px-2 ${
              effectiveTab === "USAGES"
                ? "border-b-2 border-action-primary-bg bg-action-primary-bg/5"
                : ""
            }`}
            style={[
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
          className={`py-3 px-2 ${
            effectiveTab === "HISTORY"
              ? "border-b-2 border-action-primary-bg bg-action-primary-bg/5"
              : ""
          }`}
          style={[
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
  hasInspectorData,
  inspectorFound,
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
  hasInspectorData: boolean;
  inspectorFound?: boolean;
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
  const isPhraseLookup = Boolean(selectedWord?.trim().includes(" "));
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
                      <Pressable
                        onPress={onRetryDictionary}
                        accessibilityRole="button"
                        style={{ padding: 12 }}
                      >
                        <Text style={{ color: colors.action.primaryBg }}>
                          {t("common:actions.retry")}
                        </Text>
                      </Pressable>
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

      {inspectorFound === false &&
        dictionaryTabs.length === 0 &&
        !dictionaryUnavailable &&
        !isInspecting &&
        !isPhraseLookup &&
        effectiveTab !== "USAGES" &&
        effectiveTab !== "HISTORY" && (
          <View className="mx-4 mt-4 text-text-secondary text-center py-8">
            <Text className="text-lg font-serif mb-2">
              {t("dictionary:notFound.title")}
            </Text>
            <Text className="text-sm font-mono text-text-muted">
              {t("dictionary:notFound.description", {
                term: selectedWord || "",
              })}
            </Text>
          </View>
        )}

      {!hasInspectorData &&
        !dictionaryUnavailable &&
        !isInspecting &&
        !isPhraseLookup &&
        effectiveTab !== "USAGES" &&
        effectiveTab !== "HISTORY" && (
          <Text
            accessibilityLiveRegion="polite"
            accessibilityRole="alert"
            className="text-action-destructive-bg text-center text-sm py-8 font-mono mx-4"
          >
            {t("dictionary:notFound.loadError")}
          </Text>
        )}
    </>
  );
});

export const DictionaryActionFooter = memo(function DictionaryActionFooter({
  selectedWord,
  onMarkAsKnown,
  onAddToReview,
  bottomInset = 0,
}: {
  selectedWord: string | null;
  onMarkAsKnown: (word: string) => void;
  onAddToReview?: (word: string) => void;
  bottomInset?: number;
}) {
  const { t } = useI18n();
  const { nativeWindFallbacks, colors } = useMobileTheme();
  return (
    <View
      className="flex-row gap-2 p-4 border-t border-border bg-surface-raised"
      style={[
        nativeWindFallbacks.borderTopDefault,
        { paddingBottom: Math.max(16, bottomInset) },
      ]}
    >
      <TouchableOpacity
        onPress={() => selectedWord && onMarkAsKnown(selectedWord)}
        className="flex-1 bg-surface-card border border-border py-3 rounded-xl"
        style={nativeWindFallbacks.borderDefault}
      >
        <Text className="text-text-secondary text-center text-xs font-bold uppercase tracking-wider">
          {t("dictionary:actions.markKnown")}
        </Text>
      </TouchableOpacity>
      <TouchableOpacity
        onPress={() => selectedWord && onAddToReview?.(selectedWord)}
        disabled={!selectedWord || !onAddToReview}
        className="flex-[2] bg-text-primary py-3 rounded-xl flex-row items-center justify-center gap-2"
        style={!onAddToReview ? { opacity: 0.4 } : undefined}
      >
        <Bookmark size={16} color={colors.text.inverse} />
        <Text className="text-text-inverse text-center text-xs font-bold uppercase tracking-wider">
          {t("dictionary:actions.addToReview")}
        </Text>
      </TouchableOpacity>
    </View>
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
      className="bg-surface-raised h-[85%] rounded-t-3xl p-0 border-t border-border shadow-2xl"
      style={[nativeWindFallbacks.borderTopDefault, { zIndex: 1 }, style]}
    />
  );
}

export function DictionaryLookupDragHandle() {
  const { colors } = useMobileTheme();
  return (
    <View
      style={{ height: 24, alignItems: "center", justifyContent: "center" }}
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
  sentenceHelp: ReturnType<typeof useReviewSentenceHelp>;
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
  const sheetMotion = useModalSheetMotion(visible, onClose, height);
  return (
    <Modal
      animationType="none"
      transparent
      visible={sheetMotion.presented}
      onRequestClose={sheetMotion.close}
    >
      <GestureHandlerRootView style={{ flex: 1 }}>
        {children(sheetMotion)}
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
  generatedImage,
  isGeneratingImage,
  imagePrompt,
  onExplainStyle,
  onGenerateImage,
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
  const { t, formatter, locale, formatMessage } = useI18n();
  const { colors } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const localOnly = inspectorData?.lookupPolicy === "local-only";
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
  const [dictionaryScrollOffsets] = useState(() => new Map<string, number>());
  const dictionaryTabs = useMemo<DictionaryDisplayTab[]>(() => {
    return (inspectorData?.sources || [])
      .filter(
        (source: any) =>
          source?.found ||
          ["pending", "unavailable", "error"].includes(source?.status || ""),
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
        : ["source:dictionary"]),
      ...(showUsagesTab ? ["USAGES"] : []),
      "HISTORY",
    ],
    [dictionaryTabs, inspectorData?.preferredSourceId, showUsagesTab],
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
  const scrollViewRef = useRef<ScrollView>(null);
  const [contentHeight, setContentHeight] = useState(0);
  const [tabsHeight, setTabsHeight] = useState(0);
  const conversationAnchorYRef = useRef<number | null>(null);
  const latestUserRelativeYRef = useRef<number | null>(null);
  const pendingLatestUserScrollRef = useRef(false);
  const scrollY = useRef(0);
  const explanationHeight = useRef(0);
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
  const scrollToTop = useCallback(() => {
    scrollViewRef.current?.scrollTo({ y: 0, animated: true });
  }, []);

  const scrollToLatestUserTurn = useCallback(() => {
    const anchorY = conversationAnchorYRef.current;
    const relativeY = latestUserRelativeYRef.current;
    if (anchorY === null || relativeY === null) {
      pendingLatestUserScrollRef.current = true;
      return;
    }

    pendingLatestUserScrollRef.current = false;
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

    const timer = setTimeout(scrollToLatestUserTurn, 0);
    return () => clearTimeout(timer);
  }, [
    contextualLookupSessionKey,
    latestConversationUserMessageId,
    scrollToLatestUserTurn,
  ]);

  const handleTabChange = useCallback(
    (tab: ActiveTab) => {
      onUserActivity?.();
      if (tab === effectiveTab) return;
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
      `${lookupSourceMeta?.sourceType || ""}::${lookupSourceMeta?.sourceId || ""}`,
    [lookupSourceMeta?.sourceId, lookupSourceMeta?.sourceType],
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
    automaticOwner: pronunciationOwner,
    text: selectedWord,
    enabled: visible && !localOnly,
    scopeKey: `${resetToken}::${contextualLookupSessionKey}`,
    autoPronounce,
    onStarted: onPronunciationStarted,
    source: lookupPronunciationSource,
    serverProvider: lookupPronunciationServerProvider,
  });

  useEffect(() => {
    if (!visible) {
      return;
    }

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
  const handleExplanationLayout = useCallback((event: LayoutChangeEvent) => {
    const next = event.nativeEvent.layout.height;
    const previous = explanationHeight.current;
    explanationHeight.current = next;
    const delta = next - previous;
    if (previous <= 0 || Math.abs(delta) < 1) return;
    // Streaming text or a generated image above the tabs must not pull a reader
    // back out of the dictionary. Offsets still in the explanation stay put.
    for (const [tab, y] of tabScrollOffsets.current) {
      if (y >= previous) tabScrollOffsets.current.set(tab, y + delta);
    }
    const pending = pendingTabScroll.current;
    if (pending && pending.y >= previous) pending.y += delta;
    if (scrollY.current >= previous) {
      scrollY.current += delta;
      scrollViewRef.current?.scrollTo({ y: scrollY.current, animated: false });
    }
  }, []);
  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (event?.nativeEvent?.contentOffset)
        scrollY.current = event.nativeEvent.contentOffset.y;
      onUserActivity?.();
    },
    [onUserActivity],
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
        .getContexts(selectedWord, { limit: 30 })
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

  const hasInspectorData = Boolean(inspectorData);
  const explanationContent = (
    <>
      {!localOnly && (
        <DictionaryExplanationSection
          onBeforeExpose={onMeaningExposure ? beforeMeaning : undefined}
          contextExplanation={contextExplanation}
          explanationResponseId={explanationResponseId}
          explanationStore={explanationStore}
          isExplaining={isExplaining}
          generatedImage={generatedImage}
          isGeneratingImage={isGeneratingImage}
          imagePrompt={imagePrompt}
          selectedWord={selectedWord}
          explainStyle={explainStyle}
          onExplainStyle={onExplainStyle}
          onGenerateImage={onGenerateImage}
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
        <>
          <DictionaryModalHeader
            selectedWord={inspectorData?.word || selectedWord}
            pronunciationText={selectedWord}
            allowPronunciation={!localOnly}
            isPlaying={pronunciation.isPlaying}
            preparationStatus={pronunciation.preparationStatus}
            onPlayAudio={() => pronunciation.play()}
            onPronunciationRequested={() =>
              onLookupInteraction?.({ type: "pronunciation_requested" })
            }
          />
          {pronunciation.failed && (
            <Text
              accessibilityRole="alert"
              accessibilityLiveRegion="polite"
              className="px-4 py-2 text-sm text-status-error-fg"
            >
              {pronunciation.failureDescriptor
                ? formatMessage(pronunciation.failureDescriptor)
                : t("reading:feedback.audioUnavailableMessage")}
            </Text>
          )}
        </>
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
        stickyHeaderIndices={[1]}
        contentContainerStyle={{ paddingBottom: htmlActive ? 0 : 20 }}
        onLayout={(event) => setContentHeight(event.nativeEvent.layout.height)}
        onScroll={handleScroll}
        onScrollEndDrag={handleScroll}
        onMomentumScrollEnd={handleScroll}
        onContentSizeChange={restoreTabScroll}
        scrollEventThrottle={64}
      >
        <View
          testID="dictionary-explanation-flow"
          onLayout={handleExplanationLayout}
        >
          {explanationContent}
          <DictionaryLoadingState
            isVisible={
              isInspecting &&
              !inspectorData?.found &&
              !inspectorData?.sources?.length
            }
          />
          {!isInspecting &&
          inspectorData?.dictionaryState === "unavailable" &&
          onRetryDictionary ? (
            <DictionaryReadFailure onRetry={onRetryDictionary} />
          ) : null}
        </View>
        <View
          testID="dictionary-tabs-flow"
          onLayout={(event) => setTabsHeight(event.nativeEvent.layout.height)}
          style={{ backgroundColor: colors.surface.raised }}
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
        </View>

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
                  hasInspectorData={hasInspectorData}
                  inspectorFound={inspectorData?.found}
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
                onLookupTerm={handleLookupTerm}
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

      {showVocabularyActions ? (
        <DictionaryActionFooter
          selectedWord={selectedWord}
          onMarkAsKnown={onMarkAsKnown}
          onAddToReview={onAddToReview}
          bottomInset={insets.bottom}
        />
      ) : (
        <View style={{ height: Math.max(insets.bottom, 12) }} />
      )}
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
  const [isAndroidKeyboardVisible, setIsAndroidKeyboardVisible] =
    useState(false);
  useEffect(() => {
    if (Platform.OS !== "android") return;
    if (!visible) {
      setIsAndroidKeyboardVisible(false);
      return;
    }

    const showSubscription = Keyboard.addListener("keyboardDidShow", () =>
      setIsAndroidKeyboardVisible(true),
    );
    const hideSubscription = Keyboard.addListener("keyboardDidHide", () =>
      setIsAndroidKeyboardVisible(false),
    );
    return () => {
      showSubscription.remove();
      hideSubscription.remove();
    };
  }, [visible]);

  // On Android, enable keyboard avoidance only while the IME is visible so
  // edge-to-edge navigation-bar insets cannot become stale bottom padding.
  return (
    <KeyboardAvoidingView
      testID="dictionary-modal-keyboard-avoiding"
      accessibilityViewIsModal
      className="flex-1 justify-end"
      behavior="padding"
      enabled={Platform.OS !== "android" || isAndroidKeyboardVisible}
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
              backgroundColor: sheetMotion.backdropVisible
                ? rgbaToken(colors.overlay.scrimRgb, 0.28)
                : "transparent",
            },
          ]}
        />
      </Reanimated.View>
      <DictionaryLookupSheet
        pointerEvents={sheetMotion.backdropVisible ? "auto" : "none"}
        accessibilityElementsHidden={!sheetMotion.backdropVisible}
        importantForAccessibility={
          sheetMotion.backdropVisible ? "auto" : "no-hide-descendants"
        }
        style={sheetMotion.sheetStyle}
        onTouchStart={onUserActivity}
      >
        <GestureDetector gesture={sheetMotion.gesture}>
          <View
            testID="dictionary-modal-drag-area"
            accessible={false}
            importantForAccessibility="no"
            style={{ minHeight: 44 }}
          >
            {/* The heading shares the drag target, so the visual handle slot
                can stay compact without shrinking the gesture hit area. */}
            <DictionaryLookupDragHandle />
            {header}
          </View>
        </GestureDetector>
        {children}
      </DictionaryLookupSheet>
      {/* App-root notices are behind this native Modal's presentation layer. */}
      <NativeNoticeHost />
    </KeyboardAvoidingView>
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
  const insets = useSafeAreaInsets();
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
          explainStyle={help.mode}
          onExplainStyle={(style) => void help.requestMode(style)}
          onScrollToTop={() =>
            scrollRef.current?.scrollTo({ y: 0, animated: true })
          }
          revealKey={`${help.sessionKey}:${help.mode}`}
        />
        {help.error ? (
          <View accessibilityLiveRegion="polite" className="mx-4 my-2">
            <Text className="text-status-error-fg">
              {t("learning:sentenceAssistance.errors.message")}
            </Text>
            <Pressable
              accessibilityRole="button"
              className="min-h-11 justify-center"
              onPress={() =>
                void (help.unclearError
                  ? help.reportStillUnclear()
                  : help.requestMode(help.mode))
              }
            >
              <Text className="text-action-primary-bg">
                {t("common:actions.retry")}
              </Text>
            </Pressable>
          </View>
        ) : null}
        {help.showStillUnclear ? (
          <Pressable
            testID="review-target-still-unclear"
            accessibilityRole="button"
            accessibilityState={{
              selected: help.reportedUnclear,
              disabled: !help.canReportStillUnclear,
            }}
            disabled={!help.canReportStillUnclear}
            onPress={() => void help.reportStillUnclear()}
            className="mx-4 my-2 min-h-11 items-center justify-center rounded-lg px-3"
            style={{
              backgroundColor: help.reportedUnclear
                ? colors.action.primaryBg
                : colors.surface.card,
              opacity:
                !help.reportedUnclear && !help.canReportStillUnclear ? 0.5 : 1,
            }}
          >
            <Text
              style={{
                color: help.reportedUnclear
                  ? colors.text.inverse
                  : colors.text.secondary,
              }}
            >
              {t("learning:sentenceReview.stillUnclear")}
            </Text>
          </Pressable>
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
      <View style={{ height: Math.max(insets.bottom, 12) }} />
    </DictionaryModalFrame>
  );
}

import {
  BookOpen,
  CheckCircle,
  RefreshCw,
  RotateCcw,
  SkipForward,
  TextQuote,
  Volume2,
  Zap,
} from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import { Image } from "expo-image";
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  type StyleProp,
  type TextStyle,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import {
  normalizeStudyHighlights,
  type Collocation,
} from "@lumoralingo/shared";

import {
  SentenceReviewHelpActions,
  SentenceReviewHelpPanel,
} from "./SentenceReviewAssistance";
export { SentenceReviewHelpPanel } from "./SentenceReviewAssistance";
import { buildNativeSentenceTokenSpans } from "../../reading/native/renderSentenceTokens";
import { resolveSourceListCoverUrl } from "../../sources/sourceCoverUrl";
import { rgbaToken } from "../../../styles/tokens";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";

export type SentenceReviewItemViewModel = {
  sentence_text: string;
  highlighted_items: string[];
  source_title?: string | null;
  chapter_title?: string | null;
  cover_url?: string | null;
  is_first_review: boolean;
};

export type SentenceReviewContextViewModel = {
  previous_sentence?: string | null;
  target_sentence: string;
  next_sentence?: string | null;
};

const styles = createThemedStyles(({ colors }) => ({
  surfaceStrong: {
    backgroundColor: rgbaToken(colors.surface.subtleRgb, 0.96),
    borderWidth: 1,
    borderColor: colors.border.subtle,
  },
  surfaceSoft: {
    backgroundColor: rgbaToken(colors.surface.subtleRgb, 0.92),
    borderWidth: 1,
    borderColor: colors.border.subtle,
  },
  reviewCardRadius: {
    borderRadius: 26,
  },
  cardShadow: {
    shadowColor: colors.text.primary,
    shadowOpacity: 0.08,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 3,
  },
  reviewScrollContent: {
    flexGrow: 1,
    paddingBottom: 12,
    width: "100%",
    maxWidth: 720,
    alignSelf: "center",
  },
  reviewCardFill: {
    flexGrow: 1,
  },
  targetSentenceFrame: {
    flexGrow: 1,
    justifyContent: "center",
    minHeight: 260,
    paddingVertical: 32,
  },
  assistanceSource: { marginBottom: 12, gap: 4 },
  assistanceSourceText: {
    color: colors.text.muted,
    fontSize: 12,
    lineHeight: 18,
  },
  assistanceSentence: { paddingVertical: 6 },
  assistanceSentenceText: {
    fontSize: 19,
    lineHeight: 29,
    writingDirection: "ltr",
  },
  assistanceHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginBottom: 10,
  },
  assistanceEyebrow: {
    color: colors.text.muted,
    fontSize: 10,
    lineHeight: 15,
    letterSpacing: 1.2,
    textTransform: "uppercase",
    flex: 1,
  },
  assistanceAudio: {
    height: 44,
    width: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surface.raised,
  },
  assistanceSentenceFrame: { paddingVertical: 6, gap: 10 },
  assistanceHint: {
    color: colors.text.muted,
    fontSize: 10,
    lineHeight: 16,
    textAlign: "center",
    marginTop: 10,
  },
  assistanceSpacer: { minHeight: 8, flexGrow: 1 },
  sourceCover: {
    width: 42,
    height: 56,
    borderRadius: 8,
    backgroundColor: colors.surface.canvas,
  },
}));

export const sentenceReviewStyles = styles;

export function NativeHighlightedSentence({
  text,
  highlights = [],
  collocations = [],
  clickable = false,
  onWordClick,
  style,
}: {
  text: string;
  highlights?: string[];
  collocations?: Collocation[];
  clickable?: boolean;
  onWordClick?: (word: string, context: string) => void;
  style?: StyleProp<TextStyle>;
}) {
  const { studyWordSet, studyPhraseSet } = normalizeStudyHighlights(highlights);
  const spans = buildNativeSentenceTokenSpans({
    text,
    studyWordSet,
    studyPhraseSet,
    collocations,
    preserveWordBoundaries: false,
  });

  return (
    <Text
      className="text-2xl text-text-primary font-serif leading-relaxed text-center"
      style={style}
    >
      {spans.map((span) => {
        const isInteractiveHighlight =
          span.variant === "study-word" ||
          span.variant === "study-phrase" ||
          span.variant === "vocab" ||
          span.variant === "collocation";
        const canQuery = Boolean(
          clickable && isInteractiveHighlight && span.lookupText && onWordClick,
        );

        return (
          <Text
            key={span.key}
            className={
              isInteractiveHighlight
                ? `text-category-dictionary-fg font-bold ${canQuery ? "underline" : ""}`
                : undefined
            }
            onPress={
              canQuery
                ? () => onWordClick?.(span.lookupText || span.text, text)
                : undefined
            }
          >
            {span.text}
          </Text>
        );
      })}
    </Text>
  );
}

export function SentenceReviewCard({
  currentItem,
  currentIndex,
  queueLength,
  showContext,
  contextData,
  showHelpPanel,
  helpContent,
  helpStage,
  isLoadingHelp,
  collocations = [],
  onWordClick,
  onPlayAudio,
  onToggleContext,
  onRefresh,
  loadingContext = false,
}: {
  currentItem: SentenceReviewItemViewModel;
  currentIndex: number;
  queueLength: number;
  showContext: boolean;
  contextData?: SentenceReviewContextViewModel | null;
  showHelpPanel: boolean;
  helpContent: string;
  helpStage: number;
  isLoadingHelp: boolean;
  collocations?: Collocation[];
  onWordClick?: (word: string, context: string) => void;
  onPlayAudio: (text: string) => void;
  onToggleContext: () => void;
  onRefresh: () => void;
  loadingContext?: boolean;
}) {
  const { nativeWindFallbacks, colors } = useMobileTheme();
  const { t, formatter } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const sourceTitle = currentItem.source_title?.trim();
  const chapterTitle = currentItem.chapter_title?.trim();
  const coverUrl = resolveSourceListCoverUrl(currentItem);

  return (
    <ScrollView
      className="flex-1 px-4 pt-4"
      contentContainerStyle={themedStyles.reviewScrollContent}
    >
      {sourceTitle || chapterTitle || coverUrl ? (
        <View
          className={
            showHelpPanel
              ? undefined
              : "mb-4 flex-row items-center gap-3 rounded-2xl border border-border-subtle bg-surface-raised p-3"
          }
          style={
            showHelpPanel
              ? themedStyles.assistanceSource
              : nativeWindFallbacks.borderSubtle
          }
        >
          {coverUrl && !showHelpPanel ? (
            <Image
              source={{ uri: coverUrl }}
              style={themedStyles.sourceCover}
              contentFit="cover"
            />
          ) : null}
          <View className={showHelpPanel ? "min-w-0" : "min-w-0 flex-1"}>
            {sourceTitle ? (
              <Text
                className={
                  showHelpPanel
                    ? undefined
                    : "text-sm font-bold text-text-primary"
                }
                style={
                  showHelpPanel ? themedStyles.assistanceSourceText : undefined
                }
                numberOfLines={1}
              >
                {sourceTitle}
              </Text>
            ) : null}
            {chapterTitle ? (
              <Text
                className="mt-0.5 text-xs text-text-secondary"
                numberOfLines={1}
              >
                {chapterTitle}
              </Text>
            ) : null}
          </View>
        </View>
      ) : null}

      <View
        className={
          showHelpPanel ? undefined : "bg-surface-card p-6 min-h-[300px]"
        }
        style={
          showHelpPanel
            ? themedStyles.assistanceSentence
            : [
                themedStyles.surfaceStrong,
                themedStyles.reviewCardRadius,
                themedStyles.cardShadow,
                themedStyles.reviewCardFill,
              ]
        }
      >
        <View
          className={
            showHelpPanel
              ? undefined
              : "flex-row items-center justify-between mb-4 pb-3 border-b border-border-subtle"
          }
          style={
            showHelpPanel
              ? themedStyles.assistanceHeader
              : nativeWindFallbacks.borderBottomSubtle
          }
        >
          {showHelpPanel ? (
            <Text style={themedStyles.assistanceEyebrow}>
              {t(
                currentItem.is_first_review
                  ? "learning:sentenceReview.firstReview"
                  : "learning:sentenceReview.scheduledReview",
              )}
            </Text>
          ) : (
            <View className="flex-1 mr-2 items-start">
              <View
                className="px-2 py-1 bg-surface-card rounded-full border border-border-subtle flex-row items-center gap-1.5"
                style={nativeWindFallbacks.borderSubtle}
              >
                <Text className="text-[9px] font-mono text-text-muted uppercase tracking-widest">
                  {t("learning:sentenceReview.cardPosition", {
                    current: formatter.formatNumber(currentIndex + 1),
                    total: formatter.formatNumber(queueLength),
                  })}
                </Text>
                <View className="w-px h-3 bg-border-subtle" />
                <Text className="text-[9px] font-mono text-text-muted uppercase tracking-widest">
                  {t("learning:sentenceReview.pendingCount", {
                    count: formatter.formatNumber(queueLength),
                  })}
                </Text>
              </View>
            </View>
          )}
          <View className="shrink-0 flex-row items-center gap-1.5">
            <TouchableOpacity
              className={
                showHelpPanel
                  ? undefined
                  : "w-8 h-8 rounded-lg bg-surface-card border border-border-subtle items-center justify-center"
              }
              style={
                showHelpPanel
                  ? themedStyles.assistanceAudio
                  : nativeWindFallbacks.borderSubtle
              }
              onPress={() => onPlayAudio(currentItem.sentence_text)}
              accessibilityRole="button"
              accessibilityLabel={t("learning:sentenceReview.playSentence")}
            >
              <Volume2 size={15} color={colors.text.muted} />
            </TouchableOpacity>
            <TouchableOpacity
              className={
                showHelpPanel
                  ? undefined
                  : "w-8 h-8 rounded-lg border items-center justify-center"
              }
              style={
                showHelpPanel
                  ? [
                      themedStyles.assistanceAudio,
                      showContext && nativeWindFallbacks.primarySoft,
                    ]
                  : showContext
                    ? nativeWindFallbacks.primarySoft
                    : nativeWindFallbacks.borderSubtle
              }
              onPress={onToggleContext}
              disabled={loadingContext}
              accessibilityRole="button"
              accessibilityLabel={t("learning:sentenceReview.toggleContext")}
            >
              {loadingContext ? (
                <ActivityIndicator size="small" color={colors.status.info} />
              ) : (
                <TextQuote
                  size={13}
                  color={showContext ? colors.status.info : colors.text.muted}
                />
              )}
            </TouchableOpacity>
            <TouchableOpacity
              className={
                showHelpPanel
                  ? undefined
                  : "w-8 h-8 rounded-lg bg-surface-card border border-border-subtle items-center justify-center"
              }
              style={
                showHelpPanel
                  ? themedStyles.assistanceAudio
                  : nativeWindFallbacks.borderSubtle
              }
              onPress={onRefresh}
              accessibilityRole="button"
              accessibilityLabel={t("learning:sentenceReview.refreshQueue")}
            >
              <RefreshCw size={15} color={colors.text.muted} />
            </TouchableOpacity>
          </View>
        </View>

        {showContext && contextData ? (
          <SentenceReviewContextPanel contextData={contextData} />
        ) : null}

        <View
          style={
            showHelpPanel
              ? themedStyles.assistanceSentenceFrame
              : themedStyles.targetSentenceFrame
          }
        >
          {!showHelpPanel &&
          (currentItem.highlighted_items.length > 0 ||
            collocations.length > 0) ? (
            <View className="items-center mb-5">
              <View
                className="px-3 py-1 rounded-full border flex-row items-center gap-1.5"
                style={nativeWindFallbacks.primarySubtle}
              >
                <BookOpen size={12} color={colors.text.primary} />
                <Text className="text-action-primary-bg text-[10px] font-mono uppercase tracking-widest">
                  {t("learning:sentenceReview.tapHighlights")}
                </Text>
              </View>
            </View>
          ) : null}
          <NativeHighlightedSentence
            text={currentItem.sentence_text}
            highlights={currentItem.highlighted_items}
            collocations={collocations}
            style={
              showHelpPanel ? themedStyles.assistanceSentenceText : undefined
            }
            clickable
            onWordClick={onWordClick}
          />
        </View>

        {showHelpPanel ? (
          currentItem.highlighted_items.length > 0 ||
          collocations.length > 0 ? (
            <Text style={themedStyles.assistanceHint}>
              {t("learning:sentenceReview.tapHighlights")}
            </Text>
          ) : null
        ) : (
          <View className="pt-4 items-center">
            <Text className="text-text-muted text-[10px] font-mono uppercase tracking-widest">
              {t(
                currentItem.is_first_review
                  ? "learning:sentenceReview.firstReview"
                  : "learning:sentenceReview.scheduledReview",
              )}
            </Text>
          </View>
        )}
      </View>

      {showHelpPanel ? <View style={themedStyles.assistanceSpacer} /> : null}
      {showHelpPanel ? (
        <SentenceReviewHelpPanel
          helpContent={helpContent}
          helpStage={helpStage}
          isLoadingHelp={isLoadingHelp}
        />
      ) : null}
    </ScrollView>
  );
}

export function SentenceReviewContextPanel({
  contextData,
}: {
  contextData: SentenceReviewContextViewModel;
}) {
  const { nativeWindFallbacks } = useMobileTheme();
  return (
    <View
      className="mb-6 p-4 bg-surface-raised rounded-2xl border-b border-border-subtle"
      style={nativeWindFallbacks.borderBottomSubtle}
    >
      {contextData.previous_sentence ? (
        <Text className="text-text-muted text-sm mb-2 opacity-60">
          {contextData.previous_sentence}
        </Text>
      ) : null}
      <View
        className="border-l-2 border-action-info-bg pl-3 my-2"
        style={nativeWindFallbacks.infoLeftBorder}
      >
        <Text className="text-text-primary font-medium leading-6">
          {contextData.target_sentence}
        </Text>
      </View>
      {contextData.next_sentence ? (
        <Text className="text-text-muted text-sm mt-2 opacity-60">
          {contextData.next_sentence}
        </Text>
      ) : null}
    </View>
  );
}

export function SentenceReviewActions({
  showHelpPanel,
  helpStage = 1,
  selectedAction,
  isSubmitting,
  onForgot,
  onRemembered,
  onEasy,
  onNext,
  onHelpResponse,
  onSkipHelp,
}: {
  showHelpPanel: boolean;
  helpStage?: number;
  selectedAction: "forgot" | "remembered" | "easy" | null;
  isSubmitting: boolean;
  onForgot: () => void;
  onRemembered: () => void;
  onEasy: () => void;
  onNext: () => void;
  onHelpResponse: (remembered: boolean) => void;
  onSkipHelp: () => void;
}) {
  const { nativeWindFallbacks, colors } = useMobileTheme();
  const { t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  return (
    <View className="px-4 pt-2 pb-4">
      {showHelpPanel ? (
        <SentenceReviewHelpActions
          helpStage={helpStage}
          isSubmitting={isSubmitting}
          onHelpResponse={onHelpResponse}
          onSkipHelp={onSkipHelp}
        />
      ) : (
        <View
          className="flex-row justify-between space-x-4 rounded-2xl bg-surface-card p-2"
          style={themedStyles.surfaceSoft}
        >
          <TouchableOpacity
            className="flex-1 py-4 rounded-2xl items-center justify-center border"
            style={nativeWindFallbacks.dangerSoft}
            onPress={onForgot}
            disabled={isSubmitting}
          >
            <RotateCcw color={colors.status.error} size={24} />
            <Text className="text-action-destructive-bg text-xs mt-2 font-bold uppercase">
              {t("learning:sentenceReview.forgot")}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            className="flex-1 py-4 rounded-2xl items-center justify-center border"
            style={nativeWindFallbacks.primarySoft}
            onPress={onRemembered}
            disabled={isSubmitting || selectedAction === "forgot"}
          >
            <CheckCircle color={colors.text.primary} size={24} />
            <Text className="text-action-primary-bg text-xs mt-2 font-bold uppercase">
              {t("learning:sentenceReview.remembered")}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            className="flex-1 py-4 rounded-2xl items-center justify-center border"
            style={nativeWindFallbacks.warningSoft}
            onPress={onEasy}
            disabled={isSubmitting || selectedAction === "forgot"}
          >
            <Zap color={colors.status.warning} size={24} />
            <Text className="text-status-warning-fg text-xs mt-2 font-bold uppercase">
              {t("learning:sentenceReview.easy")}
            </Text>
          </TouchableOpacity>
        </View>
      )}
      {!showHelpPanel && selectedAction ? (
        <TouchableOpacity
          className="mt-3 flex-row items-center justify-center rounded-xl bg-action-primary-bg px-6 py-4"
          disabled={isSubmitting}
          onPress={onNext}
        >
          <Text className="font-bold uppercase tracking-wide text-text-inverse">
            {t("learning:sentenceReview.next")}
          </Text>
          <SkipForward size={15} color={colors.text.inverse} />
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

export function SentenceReviewEmptyState({
  onBack,
  onRandomReview,
  onRefresh,
}: {
  onBack: () => void;
  onRandomReview: () => void;
  onRefresh: () => void;
}) {
  const { nativeWindFallbacks, colors } = useMobileTheme();
  const { t } = useI18n();
  return (
    <View className="flex-1 items-center justify-center p-6">
      <TouchableOpacity
        className="absolute left-5 top-4 flex-row items-center rounded-full border border-border-default bg-surface-card px-3 py-2"
        style={nativeWindFallbacks.borderDefault}
        onPress={onBack}
        accessibilityRole="button"
        accessibilityLabel={t("learning:sentenceReview.backToHub")}
      >
        <Text className="text-text-secondary text-xs font-bold uppercase tracking-wide">
          {t("learning:sentenceReview.back")}
        </Text>
      </TouchableOpacity>
      <View
        className="w-24 h-24 rounded-full border items-center justify-center mb-6"
        style={nativeWindFallbacks.primarySubtle}
      >
        <CheckCircle size={48} color={colors.text.primary} />
      </View>
      <Text className="text-text-primary text-3xl font-serif mt-2">
        {t("learning:sentenceReview.emptyTitle")}
      </Text>
      <Text className="text-text-secondary text-center mt-2 mb-8">
        {t("learning:sentenceReview.emptyMessage")}
      </Text>
      <View className="w-full gap-3">
        <TouchableOpacity
          className="flex-row items-center justify-center bg-action-primary-bg px-6 py-4 rounded-xl"
          onPress={onRandomReview}
        >
          <Zap size={16} color={colors.text.inverse} />
          <Text className="text-text-inverse font-bold uppercase tracking-wide ml-2">
            {t("learning:sentenceReview.randomReview")}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          className="flex-row items-center justify-center bg-surface-card px-6 py-4 rounded-xl border border-border-default"
          style={nativeWindFallbacks.borderDefault}
          onPress={onRefresh}
        >
          <RefreshCw size={16} color={colors.text.muted} />
          <Text className="text-text-primary font-bold uppercase tracking-wide ml-2">
            {t("learning:sentenceReview.refreshQueue")}
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

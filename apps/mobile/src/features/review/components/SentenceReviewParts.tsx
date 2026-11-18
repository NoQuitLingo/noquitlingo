import { useEffect, useRef } from "react";
import {
  BookOpen,
  CheckCircle,
  RefreshCw,
  RotateCcw,
  Volume2,
  Zap,
} from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  type StyleProp,
  type TextStyle,
  Text,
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
import { SentenceReviewHeader } from "./SentenceReviewHeader";
import { buildNativeSentenceTokenSpans } from "../../reading/native/renderSentenceTokens";
import { buildNativePunctuationFlexLayoutUnits } from "../../reading/native/punctuationFlexLayout";
import type { NativeSentenceTokenSpan } from "../../reading/native/types";
import {
  getNativeSentenceTokenJoinStyle,
  getNativeSentenceTokenStyle,
} from "../../reading/native/NativeSentence";
import { ForwardArrowIcon } from "../../../components/ui/DirectionalIcons";
import { rgbaToken } from "../../../styles/tokens";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";

export type SentenceReviewItemViewModel = {
  id?: number;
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
  scroll: { flexGrow: 1, flexShrink: 1, flexBasis: 0 },
  reviewScrollContent: {
    flexGrow: 1,
    paddingHorizontal: 16,
    paddingTop: 4,
    paddingBottom: 16,
    width: "100%",
    maxWidth: 768,
    alignSelf: "center",
  },
  content: { flexGrow: 1, justifyContent: "center" },
  card: {
    backgroundColor: rgbaToken(colors.surface.cardRgb, 1),
    borderWidth: 1,
    borderColor: colors.border.subtle,
    borderRadius: 24,
    borderCurve: "continuous",
    padding: 24,
    gap: 24,
  },
  sentenceFrame: { gap: 20 },
  assistanceSentenceFrame: { paddingVertical: 6, gap: 20 },
  sentenceText: {
    color: colors.text.primary,
    fontSize: 22,
    lineHeight: 28,
    marginBottom: 8,
    fontFamily: "Merriweather",
    writingDirection: "ltr",
    textAlign: "left",
  },
  assistanceSentenceText: { fontSize: 19, lineHeight: 25, marginBottom: 4 },
  tokenRow: {
    direction: "ltr",
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "baseline",
  },
  tokenUnit: {
    direction: "ltr",
    flexDirection: "row",
    alignItems: "baseline",
    flexShrink: 0,
    maxWidth: "100%",
  },
  contextFeedback: { gap: 8, marginBottom: 16 },
  contextText: {
    color: colors.text.secondary,
    fontSize: 14,
    lineHeight: 23,
    writingDirection: "ltr",
    textAlign: "left",
  },
  caption: { color: colors.text.muted, fontSize: 12, lineHeight: 18 },
  source: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  sourceText: { flex: 1, minWidth: 0, gap: 2 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginBottom: 16,
  },
  tools: { flexDirection: "row" },
  toolButton: {
    height: 44,
    width: 44,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "transparent",
    borderWidth: 0,
    borderRadius: 12,
  },
  actions: {
    width: "100%",
    maxWidth: 768,
    alignSelf: "center",
    paddingHorizontal: 16,
    paddingBottom: 16,
    flexShrink: 0,
  },
  ratingDock: {
    borderTopWidth: 1,
    borderTopColor: colors.border.subtle,
    paddingTop: 12,
    gap: 12,
  },
  ratingRow: { flexDirection: "row", gap: 10 },
  action: {
    flex: 1,
    minWidth: 0,
    minHeight: 72,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 12,
    paddingHorizontal: 6,
    borderRadius: 12,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: colors.border.default,
    backgroundColor: rgbaToken(colors.surface.cardRgb, 1),
  },
  actionText: {
    color: colors.text.primary,
    fontSize: 13,
    lineHeight: 20,
    fontWeight: "600",
    textAlign: "center",
  },
  primary: {
    backgroundColor: colors.action.primaryBg,
    borderColor: colors.action.primaryBg,
  },
  primaryText: { color: colors.action.primaryFg },
  disabled: { opacity: 0.5 },
  fullButton: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 12,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: colors.border.default,
    backgroundColor: rgbaToken(colors.surface.cardRgb, 1),
  },
  emptyScroll: { flexGrow: 1, justifyContent: "center", padding: 24 },
  emptyContent: {
    alignSelf: "center",
    width: "100%",
    maxWidth: 384,
    alignItems: "center",
  },
  emptyIcon: {
    width: 64,
    height: 64,
    borderRadius: 16,
    borderCurve: "continuous",
    backgroundColor: colors.surface.card,
    borderWidth: 1,
    borderColor: colors.border.subtle,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 24,
  },
  emptyTitle: {
    color: colors.text.primary,
    fontSize: 28,
    lineHeight: 36,
    fontWeight: "600",
    textAlign: "center",
  },
  emptyMessage: {
    color: colors.text.secondary,
    fontSize: 14,
    lineHeight: 24,
    textAlign: "center",
    marginTop: 12,
  },
  emptyActions: { width: "100%", gap: 12, marginTop: 32 },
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
  const s = useThemedStyles(styles);
  const { themeId } = useMobileTheme();
  const { studyWordSet, studyPhraseSet } = normalizeStudyHighlights(highlights);
  const spans = buildNativeSentenceTokenSpans({
    text,
    studyWordSet,
    studyPhraseSet,
    collocations,
    preserveWordBoundaries: true,
  });

  const renderSpan = (span: NativeSentenceTokenSpan) => {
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
        style={[
          s.sentenceText,
          style,
          getNativeSentenceTokenStyle(span.variant, themeId),
          getNativeSentenceTokenJoinStyle(span),
        ]}
        onPress={
          canQuery
            ? () => onWordClick?.(span.lookupText || span.text, text)
            : undefined
        }
      >
        {span.text}
      </Text>
    );
  };

  return (
    <View style={s.tokenRow}>
      {buildNativePunctuationFlexLayoutUnits(spans).map((unit) =>
        unit.spans.length === 1 ? (
          renderSpan(unit.spans[0])
        ) : (
          <View key={unit.key} style={s.tokenUnit}>
            {unit.spans.map(renderSpan)}
          </View>
        ),
      )}
    </View>
  );
}

export function SentenceReviewCard({
  currentItem,
  showContext,
  contextData,
  showHelpPanel,
  helpContent,
  helpStage,
  isLoadingHelp,
  explanationDirection = "ltr",
  collocations = [],
  onWordClick,
  onPlayAudio,
  onToggleContext,
  onRefresh,
  loadingContext = false,
  contextError = false,
}: {
  currentItem: SentenceReviewItemViewModel;
  showContext: boolean;
  contextData?: SentenceReviewContextViewModel | null;
  showHelpPanel: boolean;
  helpContent: string;
  helpStage: number;
  isLoadingHelp: boolean;
  explanationDirection?: "ltr" | "rtl";
  collocations?: Collocation[];
  onWordClick?: (word: string, context: string) => void;
  onPlayAudio: (text: string) => void;
  onToggleContext: () => void;
  onRefresh: () => void;
  loadingContext?: boolean;
  contextError?: boolean;
}) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const s = useThemedStyles(styles);
  const scrollRef = useRef<ScrollView>(null);
  const sourceTitle = currentItem.source_title?.trim();
  const chapterTitle = currentItem.chapter_title?.trim();
  const context = showContext ? contextData : null;

  useEffect(() => {
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [
    currentItem.id,
    currentItem.sentence_text,
    showContext,
    showHelpPanel,
    helpStage,
  ]);

  return (
    <ScrollView
      ref={scrollRef}
      style={s.scroll}
      contentContainerStyle={s.reviewScrollContent}
    >
      <View style={s.header}>
        <View style={s.source}>
          <View style={s.sourceText}>
            {sourceTitle ? (
              <Text style={s.caption} numberOfLines={1}>
                {sourceTitle}
              </Text>
            ) : null}
            {chapterTitle ? (
              <Text style={s.caption} numberOfLines={1}>
                {chapterTitle}
              </Text>
            ) : null}
          </View>
        </View>
        <View style={s.tools}>
          <Pressable
            style={s.toolButton}
            android_ripple={{ color: colors.surface.subtle }}
            onPress={() => onPlayAudio(currentItem.sentence_text)}
            accessibilityRole="button"
            accessibilityLabel={t("learning:sentenceReview.playSentence")}
          >
            <Volume2 size={18} color={colors.text.secondary} />
          </Pressable>
          <Pressable
            style={[s.toolButton, loadingContext && s.disabled]}
            android_ripple={{ color: colors.surface.subtle }}
            onPress={onToggleContext}
            disabled={loadingContext}
            accessibilityRole="button"
            accessibilityLabel={t("learning:sentenceReview.toggleContext")}
            accessibilityState={{
              selected: showContext,
              disabled: loadingContext,
              busy: loadingContext,
            }}
          >
            {loadingContext ? (
              <ActivityIndicator size="small" color={colors.text.secondary} />
            ) : (
              <BookOpen
                size={18}
                color={
                  showContext ? colors.action.primaryBg : colors.text.secondary
                }
              />
            )}
          </Pressable>
          <Pressable
            style={s.toolButton}
            android_ripple={{ color: colors.surface.subtle }}
            onPress={onRefresh}
            accessibilityRole="button"
            accessibilityLabel={t("learning:sentenceReview.refreshQueue")}
          >
            <RefreshCw size={18} color={colors.text.secondary} />
          </Pressable>
        </View>
      </View>
      {contextError ? (
        <View style={s.contextFeedback} accessibilityLiveRegion="polite">
          <Text style={s.caption}>
            {t("learning:sentenceReview.errors.contextUnavailable")}
          </Text>
          <Pressable
            style={s.fullButton}
            accessibilityRole="button"
            accessibilityLabel={t("common:actions.retry")}
            onPress={onToggleContext}
            disabled={loadingContext}
          >
            <Text style={s.actionText}>{t("common:actions.retry")}</Text>
          </Pressable>
        </View>
      ) : null}
      <View style={s.content}>
        <View style={showHelpPanel ? s.assistanceSentenceFrame : s.card}>
          {!showHelpPanel ? (
            <Text style={s.caption}>
              {t(
                currentItem.is_first_review
                  ? "learning:sentenceReview.firstReview"
                  : "learning:sentenceReview.scheduledReview",
              )}
            </Text>
          ) : null}
          <View style={s.sentenceFrame}>
            {context?.previous_sentence ? (
              <Text style={s.contextText}>{context.previous_sentence}</Text>
            ) : null}
            <NativeHighlightedSentence
              text={currentItem.sentence_text}
              highlights={currentItem.highlighted_items}
              collocations={collocations}
              style={showHelpPanel ? s.assistanceSentenceText : undefined}
              clickable
              onWordClick={onWordClick}
            />
            {context?.next_sentence ? (
              <Text style={s.contextText}>{context.next_sentence}</Text>
            ) : null}
          </View>
          {!showHelpPanel &&
          (currentItem.highlighted_items.length > 0 ||
            collocations.length > 0) ? (
            <Text style={s.caption}>
              {t("learning:sentenceReview.tapHighlights")}
            </Text>
          ) : null}
        </View>
        {showHelpPanel ? (
          <SentenceReviewHelpPanel
            helpContent={helpContent}
            helpStage={helpStage}
            isLoadingHelp={isLoadingHelp}
            explanationDirection={explanationDirection}
          />
        ) : null}
      </View>
    </ScrollView>
  );
}

export function SentenceReviewRatingButtons({
  selectedAction,
  advanceError = false,
  isSubmitting,
  disabled = false,
  onForgot,
  onRemembered,
  onEasy,
}: {
  selectedAction: "forgot" | "remembered" | "easy" | null;
  advanceError?: boolean;
  isSubmitting: boolean;
  disabled?: boolean;
  onForgot: () => void;
  onRemembered: () => void;
  onEasy: () => void;
}) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const s = useThemedStyles(styles);
  const options = [
    {
      action: "forgot",
      label: t("learning:sentenceReview.forgot"),
      Icon: RotateCcw,
      onPress: onForgot,
    },
    {
      action: "remembered",
      label: t("learning:sentenceReview.remembered"),
      Icon: CheckCircle,
      onPress: onRemembered,
    },
    {
      action: "easy",
      label: t("learning:sentenceReview.easy"),
      Icon: Zap,
      onPress: onEasy,
    },
  ] as const;
  return (
    <View style={s.ratingRow}>
      {options.map(({ action, label, Icon, onPress }) => {
        const selected = selectedAction === action;
        const actionDisabled =
          disabled ||
          isSubmitting ||
          advanceError ||
          (selectedAction === "forgot" && action !== "forgot");
        return (
          <Pressable
            key={action}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{
              selected,
              disabled: actionDisabled,
              busy: isSubmitting,
            }}
            disabled={actionDisabled}
            onPress={onPress}
            style={[
              s.action,
              selected && s.primary,
              actionDisabled && s.disabled,
            ]}
            android_ripple={{ color: colors.border.subtle }}
          >
            <Icon
              size={18}
              color={selected ? colors.action.primaryFg : colors.text.secondary}
            />
            <Text style={[s.actionText, selected && s.primaryText]}>
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function SentenceReviewActions({
  showHelpPanel,
  helpStage = 1,
  selectedAction,
  advanceError = false,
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
  advanceError?: boolean;
  isSubmitting: boolean;
  onForgot: () => void;
  onRemembered: () => void;
  onEasy: () => void;
  onNext: () => void;
  onHelpResponse: (remembered: boolean) => void;
  onSkipHelp: () => void;
}) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const s = useThemedStyles(styles);

  return (
    <View style={s.actions}>
      {showHelpPanel ? (
        <SentenceReviewHelpActions
          helpStage={helpStage}
          isSubmitting={isSubmitting}
          onHelpResponse={onHelpResponse}
          onSkipHelp={onSkipHelp}
        />
      ) : (
        <View style={s.ratingDock}>
          <SentenceReviewRatingButtons
            selectedAction={selectedAction}
            advanceError={advanceError}
            isSubmitting={isSubmitting}
            onForgot={onForgot}
            onRemembered={onRemembered}
            onEasy={onEasy}
          />
          {selectedAction === "forgot" || advanceError ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t(
                advanceError
                  ? "common:actions.retry"
                  : "learning:sentenceReview.next",
              )}
              accessibilityState={{
                disabled: isSubmitting,
                busy: isSubmitting,
              }}
              disabled={isSubmitting}
              onPress={onNext}
              style={[s.fullButton, s.primary, isSubmitting && s.disabled]}
              android_ripple={{ color: colors.border.subtle }}
            >
              <Text style={[s.actionText, s.primaryText]}>
                {t(
                  advanceError
                    ? "common:actions.retry"
                    : "learning:sentenceReview.next",
                )}
              </Text>
              {isSubmitting ? (
                <ActivityIndicator
                  size="small"
                  color={colors.action.primaryFg}
                />
              ) : (
                <ForwardArrowIcon size={16} color={colors.action.primaryFg} />
              )}
            </Pressable>
          ) : null}
        </View>
      )}
    </View>
  );
}

export function SentenceReviewEmptyState({
  loadFailed = false,
  onBack,
  onRandomReview,
  onRefresh,
}: {
  loadFailed?: boolean;
  onBack: () => void;
  onRandomReview: () => void;
  onRefresh: () => void;
}) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const s = useThemedStyles(styles);
  return (
    <>
      <SentenceReviewHeader currentIndex={0} queueLength={0} onBack={onBack} />
      <ScrollView contentContainerStyle={s.emptyScroll}>
        <View
          style={s.emptyContent}
          accessibilityLiveRegion={loadFailed ? "polite" : undefined}
        >
          <View style={s.emptyIcon}>
            {loadFailed ? (
              <RefreshCw size={28} color={colors.text.secondary} />
            ) : (
              <CheckCircle size={28} color={colors.text.secondary} />
            )}
          </View>
          <Text accessibilityRole="header" style={s.emptyTitle}>
            {t(
              loadFailed
                ? "learning:reviewHub.mobileUnavailableTitle"
                : "learning:sentenceReview.emptyTitle",
            )}
          </Text>
          <Text style={s.emptyMessage}>
            {t(
              loadFailed
                ? "learning:reviewHub.mobileUnavailableMessage"
                : "learning:sentenceReview.emptyMessage",
            )}
          </Text>
          <View style={s.emptyActions}>
            {!loadFailed ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("learning:sentenceReview.randomReview")}
                style={[s.fullButton, s.primary]}
                android_ripple={{ color: colors.border.subtle }}
                onPress={onRandomReview}
              >
                <Zap size={16} color={colors.action.primaryFg} />
                <Text style={[s.actionText, s.primaryText]}>
                  {t("learning:sentenceReview.randomReview")}
                </Text>
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("learning:sentenceReview.refreshQueue")}
              style={s.fullButton}
              android_ripple={{ color: colors.surface.subtle }}
              onPress={onRefresh}
            >
              <RefreshCw size={16} color={colors.text.secondary} />
              <Text style={s.actionText}>
                {t("learning:sentenceReview.refreshQueue")}
              </Text>
            </Pressable>
          </View>
        </View>
      </ScrollView>
    </>
  );
}

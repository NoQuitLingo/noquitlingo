import { useI18n } from "@noquitlingo/i18n/react";
import { CheckCircle2, X } from "lucide-react-native";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { rgbaToken } from "../../../styles/tokens";
import { NativeBottomSheet } from "../../../components/ui/NativeBottomSheet";
import type { ReadingReviewAgendaItem } from "../readingReviewNavigation";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";

interface ReadingReviewSheetProps {
  visible: boolean;
  title: string;
  reviewSessionId: number | string | null;
  isReviewSessionLoading: boolean;
  isReviewSubmitting: boolean;
  targets: ReadingReviewAgendaItem[];
  savedLookupCount: number;
  onClose: () => void;
  onJumpToSentence: (sentenceIndex: number) => void;
  onComplete: () => void;
  onUserActivity?: () => void;
}

// Mobile counterpart of the desktop ReadingContentReviewSidebar. It presents
// the review agenda while lookups remain durable session signals behind the
// scenes. See docs/plans/2026-06-12-review-workspace-design.md.
export function ReadingReviewSheet({
  visible,
  title,
  reviewSessionId,
  isReviewSessionLoading,
  isReviewSubmitting,
  targets,
  savedLookupCount,
  onClose,
  onJumpToSentence,
  onComplete,
  onUserActivity,
}: ReadingReviewSheetProps) {
  const { colors } = useMobileTheme();
  const { t, formatter } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const insets = useSafeAreaInsets();
  const actionsDisabled =
    reviewSessionId === null || isReviewSessionLoading || isReviewSubmitting;
  const revisitedTargetCount = targets.filter(
    (target) => target.wasLookedUpAgain,
  ).length;

  // Guard the session-gated actions in the handler too, not only via the
  // disabled prop, so the contract holds regardless of how the press is fired.
  const handleComplete = () => {
    if (!actionsDisabled) {
      onComplete();
    }
  };

  if (!visible) {
    return null;
  }

  return (
    <NativeBottomSheet
      testID="reading-review-modal"
      backdropTestID="reading-review-backdrop"
      visible
      onDismiss={() => {
        onUserActivity?.();
        onClose();
      }}
      snapPoints={["100%"]}
    >
      <View
        testID="reading-review-sheet"
        style={themedStyles.sheet}
        onTouchStart={onUserActivity}
      >
        <View style={themedStyles.header}>
          <View style={themedStyles.headerTextBlock}>
            <Text style={themedStyles.eyebrow}>
              {t("reading:articleReview")}
            </Text>
            <Text style={themedStyles.title} numberOfLines={1}>
              {title}
            </Text>
          </View>
          <Pressable
            testID="reading-review-close"
            accessibilityLabel={t("reading:review.closePanel")}
            onPress={onClose}
            style={themedStyles.closeButton}
          >
            <X size={16} color={colors.text.secondary} />
          </Pressable>
        </View>

        <Text style={themedStyles.helperText}>
          {t("reading:review.helper")}
        </Text>

        <View style={themedStyles.listHeader}>
          <Text style={themedStyles.listHeaderTitle}>
            {t("reading:review.reviewTargets")}
          </Text>
          {targets.length > 0 ? (
            <Text style={themedStyles.listHeaderMeta}>
              {t("reading:review.revisitedCount", {
                count: formatter.formatNumber(revisitedTargetCount),
              })}
            </Text>
          ) : null}
        </View>

        <ScrollView
          style={themedStyles.list}
          contentContainerStyle={themedStyles.listContent}
        >
          {targets.length === 0 ? (
            <View testID="reading-review-empty" style={themedStyles.emptyState}>
              <Text style={themedStyles.emptyText}>
                {t("reading:review.empty")}
              </Text>
            </View>
          ) : (
            targets.map((target) => (
              <Pressable
                key={target.key}
                testID={`reading-review-target-${target.sentenceIndex}-${target.text}`}
                accessibilityLabel={t("reading:review.jumpToSentence", {
                  target: target.text,
                  sentence: formatter.formatNumber(target.sentenceIndex + 1),
                })}
                style={themedStyles.row}
                onPress={() => {
                  onClose();
                  onJumpToSentence(target.sentenceIndex);
                }}
              >
                <View style={themedStyles.rowBody}>
                  <View style={themedStyles.rowTextBlock}>
                    <Text style={themedStyles.rowText} numberOfLines={1}>
                      {target.text}
                    </Text>
                    <Text style={themedStyles.rowMeta}>
                      {t("reading:review.targetMeta", {
                        type: t(
                          target.queryType === "phrase"
                            ? "reading:review.queryTypes.phrase"
                            : "reading:review.queryTypes.word",
                        ),
                        sentence: formatter.formatNumber(
                          target.sentenceIndex + 1,
                        ),
                      })}
                    </Text>
                  </View>
                  <View
                    style={[
                      themedStyles.targetStatus,
                      target.wasLookedUpAgain
                        ? themedStyles.targetStatusRevisited
                        : null,
                    ]}
                  >
                    <Text
                      style={[
                        themedStyles.targetStatusText,
                        target.wasLookedUpAgain
                          ? themedStyles.targetStatusTextRevisited
                          : null,
                      ]}
                    >
                      {t(
                        target.wasLookedUpAgain
                          ? "reading:review.lookedUpAgain"
                          : "reading:review.toReview",
                      )}
                    </Text>
                  </View>
                </View>
                <Text style={themedStyles.rowContext} numberOfLines={2}>
                  {target.sentenceText || t("reading:review.noSentenceContext")}
                </Text>
              </Pressable>
            ))
          )}
        </ScrollView>

        <View
          style={[
            themedStyles.footer,
            { paddingBottom: Math.max(insets.bottom + 12, 18) },
          ]}
        >
          <View style={themedStyles.statusPill}>
            <Text style={themedStyles.statusText}>
              {isReviewSessionLoading
                ? t("reading:review.starting")
                : reviewSessionId
                  ? t("reading:review.activeSession", {
                      count: savedLookupCount,
                      sessionId: String(reviewSessionId),
                      lookupCount: formatter.formatNumber(savedLookupCount),
                    })
                  : t("reading:review.unavailable")}
            </Text>
          </View>

          <View style={themedStyles.footerActions}>
            <Pressable
              testID="reading-review-complete"
              disabled={actionsDisabled}
              onPress={handleComplete}
              style={[
                themedStyles.completeButton,
                actionsDisabled ? themedStyles.actionDisabled : null,
              ]}
            >
              {isReviewSubmitting ? (
                <ActivityIndicator size="small" color={colors.text.inverse} />
              ) : (
                <CheckCircle2 size={16} color={colors.text.inverse} />
              )}
              <Text style={themedStyles.completeText}>
                {t("reading:review.completeNext")}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </NativeBottomSheet>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  sheet: {
    flex: 1,
    overflow: "hidden",
    backgroundColor: colors.surface.raised,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 20,
    paddingTop: 8,
  },
  headerTextBlock: {
    flex: 1,
  },
  eyebrow: {
    color: colors.text.muted,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.8,
    textTransform: "uppercase",
  },
  title: {
    marginTop: 4,
    color: colors.text.primary,
    fontSize: 18,
    fontWeight: "700",
  },
  closeButton: {
    alignItems: "center",
    justifyContent: "center",
    width: 34,
    height: 34,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border.default,
    backgroundColor: colors.surface.card,
  },
  helperText: {
    marginTop: 12,
    paddingHorizontal: 20,
    color: colors.text.secondary,
    fontSize: 12,
    lineHeight: 18,
  },
  listHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 8,
  },
  listHeaderTitle: {
    color: colors.text.primary,
    fontSize: 14,
    fontWeight: "700",
  },
  listHeaderMeta: {
    color: colors.text.muted,
    fontSize: 11,
  },
  list: {
    flexShrink: 1,
    paddingHorizontal: 16,
  },
  listContent: {
    paddingBottom: 8,
  },
  row: {
    marginBottom: 8,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.border.default,
    backgroundColor: colors.surface.card,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  rowBody: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
  },
  rowTextBlock: {
    flex: 1,
  },
  rowText: {
    color: colors.text.primary,
    fontSize: 14,
    fontWeight: "700",
  },
  rowMeta: {
    marginTop: 4,
    color: colors.text.muted,
    fontSize: 10,
    fontWeight: "600",
    letterSpacing: 0.8,
    textTransform: "uppercase",
  },
  targetStatus: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.border.default,
    backgroundColor: colors.surface.canvas,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  targetStatusRevisited: {
    borderColor: rgbaToken(colors.action.primaryBgRgb, 0.3),
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.1),
  },
  targetStatusText: {
    color: colors.text.muted,
    fontSize: 10,
    fontWeight: "700",
  },
  targetStatusTextRevisited: {
    color: colors.action.primaryBg,
  },
  rowContext: {
    marginTop: 8,
    color: colors.text.secondary,
    fontSize: 12,
    lineHeight: 18,
  },
  emptyState: {
    borderRadius: 16,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: colors.border.default,
    backgroundColor: colors.surface.card,
    paddingHorizontal: 16,
    paddingVertical: 18,
  },
  emptyText: {
    color: colors.text.muted,
    fontSize: 13,
    lineHeight: 20,
  },
  footer: {
    borderTopWidth: 1,
    borderTopColor: colors.border.default,
    backgroundColor: colors.surface.raised,
    paddingHorizontal: 20,
    paddingTop: 14,
  },
  statusPill: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border.default,
    backgroundColor: colors.surface.canvas,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  statusText: {
    color: colors.text.secondary,
    fontSize: 12,
    lineHeight: 18,
  },
  footerActions: {
    flexDirection: "row",
    gap: 10,
    marginTop: 12,
  },
  completeButton: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 14,
    backgroundColor: colors.action.primaryBg,
    paddingVertical: 13,
  },
  completeText: {
    color: colors.text.inverse,
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.8,
    textTransform: "uppercase",
  },
  actionDisabled: {
    opacity: 0.6,
  },
}));

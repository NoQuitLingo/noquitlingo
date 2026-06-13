import { useEffect, useRef, useState } from "react";
import { CheckCircle2, RotateCcw, Trash2, X } from "lucide-react-native";
import {
  ActivityIndicator,
  Animated,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { colorTokens, rgbaToken } from "../../../styles/tokens";
import type { ReadingReviewSignalPayload } from "../readingReviewSignals";

interface ReadingReviewSheetProps {
  visible: boolean;
  title: string;
  reviewSessionId: number | null;
  isReviewSessionLoading: boolean;
  isReviewSubmitting: boolean;
  signals: ReadingReviewSignalPayload[];
  onClose: () => void;
  onJumpToSentence: (sentenceIndex: number) => void;
  onRemoveSignal: (signalKey: string) => void;
  onClearAll: () => void;
  onComplete: () => void;
  onAbandon: () => void;
}

// Mobile counterpart of the desktop ReadingContentReviewSidebar: same content
// model (session state, collected unclear words/phrases, remove one, clear all,
// sticky Complete + Abandon) presented as a bottom sheet instead of a fixed
// right-hand panel. See docs/plans/2026-06-12-review-workspace-design.md.
export function ReadingReviewSheet({
  visible,
  title,
  reviewSessionId,
  isReviewSessionLoading,
  isReviewSubmitting,
  signals,
  onClose,
  onJumpToSentence,
  onRemoveSignal,
  onClearAll,
  onComplete,
  onAbandon,
}: ReadingReviewSheetProps) {
  const insets = useSafeAreaInsets();
  const entryProgress = useRef(new Animated.Value(0)).current;
  const [abandonArmed, setAbandonArmed] = useState(false);
  const actionsDisabled =
    reviewSessionId === null || isReviewSessionLoading || isReviewSubmitting;
  const clearDisabled = signals.length === 0 || actionsDisabled;

  useEffect(() => {
    if (!visible) return;

    entryProgress.setValue(0);
    Animated.timing(entryProgress, {
      toValue: 1,
      duration: 160,
      useNativeDriver: true,
    }).start();
  }, [entryProgress, visible]);

  useEffect(() => {
    if (!visible || actionsDisabled) {
      setAbandonArmed(false);
    }
  }, [actionsDisabled, visible]);

  const backdropAnimatedStyle = {
    opacity: entryProgress,
  };
  const sheetAnimatedStyle = {
    opacity: entryProgress,
    transform: [
      {
        translateY: entryProgress.interpolate({
          inputRange: [0, 1],
          outputRange: [28, 0],
        }),
      },
    ],
  };

  // Guard the session-gated actions in the handler too, not only via the
  // disabled prop, so the contract holds regardless of how the press is fired.
  const handleComplete = () => {
    if (!actionsDisabled) {
      setAbandonArmed(false);
      onComplete();
    }
  };
  const handleAbandon = () => {
    if (actionsDisabled) return;
    if (!abandonArmed) {
      setAbandonArmed(true);
      return;
    }
    setAbandonArmed(false);
    onAbandon();
  };
  const handleClearAll = () => {
    if (!clearDisabled) {
      setAbandonArmed(false);
      onClearAll();
    }
  };

  if (!visible) {
    return null;
  }

  return (
    <Modal
      testID="reading-review-modal"
      visible={true}
      transparent={true}
      animationType="none"
      onRequestClose={onClose}
    >
      <View style={styles.modalRoot}>
        <Animated.View style={[styles.backdrop, backdropAnimatedStyle]}>
          <Pressable
            testID="reading-review-backdrop"
            onPress={onClose}
            style={styles.backdropPressTarget}
          />
        </Animated.View>
        <Animated.View
          testID="reading-review-sheet"
          style={[styles.sheet, sheetAnimatedStyle]}
        >
          <View style={styles.handleArea}>
            <View style={styles.handle} />
          </View>

          <View style={styles.header}>
            <View style={styles.headerTextBlock}>
              <Text style={styles.eyebrow}>Article Review</Text>
              <Text style={styles.title} numberOfLines={1}>
                {title}
              </Text>
            </View>
            <Pressable
              testID="reading-review-close"
              accessibilityLabel="Close article review panel"
              onPress={onClose}
              style={styles.closeButton}
            >
              <X size={16} color={colorTokens.text.secondary} />
            </Pressable>
          </View>

          <Text style={styles.helperText}>
            Session only. Tap unclear words or phrases in the article to collect
            them here.
          </Text>

          <View style={styles.listHeader}>
            <Text style={styles.listHeaderTitle}>Unclear words and phrases</Text>
            <Pressable
              testID="reading-review-clear-all"
              disabled={clearDisabled}
              onPress={handleClearAll}
            >
              <Text
                style={[
                  styles.clearAllText,
                  clearDisabled ? styles.clearAllDisabled : null,
                ]}
              >
                Clear all
              </Text>
            </Pressable>
          </View>

          <ScrollView
            style={styles.list}
            contentContainerStyle={styles.listContent}
          >
            {signals.length === 0 ? (
              <View testID="reading-review-empty" style={styles.emptyState}>
                <Text style={styles.emptyText}>
                  Nothing collected yet. Tap a word or phrase in the article to
                  add it here and open the lookup popup.
                </Text>
              </View>
            ) : (
              signals.map((signal) => {
                const isPhrase = signal.signal_text.includes(" ");
                return (
                  <Pressable
                    key={signal.signal_key}
                    testID={`reading-review-row-${signal.signal_key}`}
                    style={styles.row}
                    onPress={() => onJumpToSentence(signal.sentence_index)}
                  >
                    <View style={styles.rowBody}>
                      <View style={styles.rowTextBlock}>
                        <Text style={styles.rowText} numberOfLines={1}>
                          {signal.signal_text}
                        </Text>
                        <Text style={styles.rowMeta}>
                          {isPhrase ? "phrase" : "word"} · sentence{" "}
                          {signal.sentence_index + 1}
                        </Text>
                      </View>
                      <Pressable
                        testID={`reading-review-remove-${signal.signal_key}`}
                        accessibilityLabel={`Remove ${signal.signal_text} from this review`}
                        disabled={actionsDisabled}
                        hitSlop={8}
                        onPress={() => onRemoveSignal(signal.signal_key)}
                        style={styles.removeButton}
                      >
                        <Trash2 size={15} color={colorTokens.text.muted} />
                      </Pressable>
                    </View>
                    <Text style={styles.rowContext} numberOfLines={2}>
                      {signal.sentence_text || "No sentence context"}
                    </Text>
                  </Pressable>
                );
              })
            )}
          </ScrollView>

          <View
            style={[
              styles.footer,
              { paddingBottom: Math.max(insets.bottom + 12, 18) },
            ]}
          >
            <View style={styles.statusPill}>
              <Text style={styles.statusText}>
                {isReviewSessionLoading
                  ? "Starting review session..."
                  : reviewSessionId
                    ? `Review session #${reviewSessionId} is active.`
                    : "Session unavailable. Reload this review if actions stay disabled."}
              </Text>
            </View>

            <View style={styles.footerActions}>
              <Pressable
                testID="reading-review-complete"
                disabled={actionsDisabled}
                onPress={handleComplete}
                style={[
                  styles.completeButton,
                  actionsDisabled ? styles.actionDisabled : null,
                ]}
              >
                {isReviewSubmitting ? (
                  <ActivityIndicator
                    size="small"
                    color={colorTokens.text.inverse}
                  />
                ) : (
                  <CheckCircle2 size={16} color={colorTokens.text.inverse} />
                )}
                <Text style={styles.completeText}>Complete & Next</Text>
              </Pressable>
              <Pressable
                testID="reading-review-abandon"
                disabled={actionsDisabled}
                onPress={handleAbandon}
                style={[
                  styles.abandonButton,
                  abandonArmed ? styles.abandonButtonArmed : null,
                  actionsDisabled ? styles.actionDisabled : null,
                ]}
              >
                <RotateCcw
                  size={16}
                  color={
                    abandonArmed
                      ? colorTokens.text.inverse
                      : colorTokens.text.secondary
                  }
                />
                <Text
                  numberOfLines={1}
                  style={[
                    styles.abandonText,
                    abandonArmed ? styles.abandonTextArmed : null,
                  ]}
                >
                  {abandonArmed ? "Confirm" : "Abandon"}
                </Text>
              </Pressable>
            </View>
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  modalRoot: {
    flex: 1,
    justifyContent: "flex-end",
  },
  backdrop: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: rgbaToken(colorTokens.overlay.scrimRgb, 0.28),
  },
  backdropPressTarget: {
    flex: 1,
  },
  sheet: {
    maxHeight: "82%",
    overflow: "hidden",
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    backgroundColor: colorTokens.surface.raised,
    shadowColor: colorTokens.overlay.scrim,
    shadowOpacity: 0.12,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: -4 },
    elevation: 24,
  },
  handleArea: {
    alignItems: "center",
    paddingTop: 10,
    paddingBottom: 12,
  },
  handle: {
    width: 42,
    height: 4,
    borderRadius: 999,
    backgroundColor: colorTokens.action.secondaryBg,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 20,
  },
  headerTextBlock: {
    flex: 1,
  },
  eyebrow: {
    color: colorTokens.text.muted,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.8,
    textTransform: "uppercase",
  },
  title: {
    marginTop: 4,
    color: colorTokens.text.primary,
    fontSize: 18,
    fontWeight: "700",
  },
  countBadge: {
    alignItems: "flex-end",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colorTokens.border.default,
    backgroundColor: colorTokens.surface.canvas,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  countLabel: {
    color: colorTokens.text.muted,
    fontSize: 9,
    fontWeight: "700",
    letterSpacing: 1.4,
    textTransform: "uppercase",
  },
  countValue: {
    marginTop: 2,
    color: colorTokens.text.primary,
    fontSize: 20,
    fontWeight: "700",
  },
  closeButton: {
    alignItems: "center",
    justifyContent: "center",
    width: 34,
    height: 34,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colorTokens.border.default,
    backgroundColor: colorTokens.surface.card,
  },
  helperText: {
    marginTop: 12,
    paddingHorizontal: 20,
    color: colorTokens.text.secondary,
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
    color: colorTokens.text.primary,
    fontSize: 14,
    fontWeight: "700",
  },
  clearAllText: {
    color: colorTokens.action.primaryBg,
    fontSize: 12,
    fontWeight: "700",
  },
  clearAllDisabled: {
    color: colorTokens.text.muted,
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
    borderColor: colorTokens.border.default,
    backgroundColor: colorTokens.surface.card,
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
    color: colorTokens.text.primary,
    fontSize: 14,
    fontWeight: "700",
  },
  rowMeta: {
    marginTop: 4,
    color: colorTokens.text.muted,
    fontSize: 10,
    fontWeight: "600",
    letterSpacing: 0.8,
    textTransform: "uppercase",
  },
  removeButton: {
    alignItems: "center",
    justifyContent: "center",
    width: 28,
    height: 28,
    borderRadius: 999,
  },
  rowContext: {
    marginTop: 8,
    color: colorTokens.text.secondary,
    fontSize: 12,
    lineHeight: 18,
  },
  emptyState: {
    borderRadius: 16,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: colorTokens.border.default,
    backgroundColor: colorTokens.surface.card,
    paddingHorizontal: 16,
    paddingVertical: 18,
  },
  emptyText: {
    color: colorTokens.text.muted,
    fontSize: 13,
    lineHeight: 20,
  },
  footer: {
    borderTopWidth: 1,
    borderTopColor: colorTokens.border.default,
    backgroundColor: colorTokens.surface.raised,
    paddingHorizontal: 20,
    paddingTop: 14,
  },
  statusPill: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colorTokens.border.default,
    backgroundColor: colorTokens.surface.canvas,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  statusText: {
    color: colorTokens.text.secondary,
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
    backgroundColor: colorTokens.action.primaryBg,
    paddingVertical: 13,
  },
  completeText: {
    color: colorTokens.text.inverse,
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.8,
    textTransform: "uppercase",
  },
  abandonButton: {
    width: 126,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colorTokens.border.default,
    backgroundColor: colorTokens.surface.card,
    paddingHorizontal: 18,
    paddingVertical: 13,
  },
  abandonButtonArmed: {
    borderColor: colorTokens.status.error,
    backgroundColor: colorTokens.status.error,
  },
  abandonText: {
    color: colorTokens.text.secondary,
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.8,
    textTransform: "uppercase",
  },
  abandonTextArmed: {
    color: colorTokens.text.inverse,
  },
  actionDisabled: {
    opacity: 0.6,
  },
});

import React, { useCallback, useEffect, useMemo, useRef } from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  countNavigableEpubTocItems,
  findActiveEpubTocItem,
  flattenEpubToc,
  type EpubTocItem,
} from "@lumoralingo/shared";
import { colorTokens, rgbaToken } from "../../../styles/tokens";

export type ReadingTocItemAction =
  | { type: "current"; sourceId: string }
  | { type: "navigate"; sourceId: string };

export type ReadingTocProgress = {
  status?: "not_started" | "in_progress" | "completed" | null;
  progressPercent?: number | null;
};

interface ReadingTocSheetProps {
  visible: boolean;
  toc: EpubTocItem[];
  currentSourceId: string;
  tocProgressBySourceId?: Record<string, ReadingTocProgress>;
  onClose: () => void;
  onSelectSourceId: (sourceId: string, actionType: ReadingTocItemAction["type"]) => void;
}

// Keep a little context above the current chapter when auto-scrolling.
const AUTO_SCROLL_TOP_OFFSET = 96;

function getTocProgressLabel(progress?: ReadingTocProgress | null) {
  if (!progress) return null;
  if (progress.status === "completed") return "Done";
  const percent = Math.round(Number(progress.progressPercent) || 0);
  if (progress.status === "in_progress" || percent > 0) {
    return `${Math.max(1, Math.min(99, percent))}%`;
  }
  return null;
}

export function resolveReadingTocItemAction(
  item: EpubTocItem,
  currentSourceId: string,
): ReadingTocItemAction | null {
  if (!item.source_id) {
    return null;
  }
  return item.source_id === currentSourceId
    ? { type: "current", sourceId: item.source_id }
    : { type: "navigate", sourceId: item.source_id };
}

export function ReadingTocSheet({
  visible,
  toc,
  currentSourceId,
  tocProgressBySourceId = {},
  onClose,
  onSelectSourceId,
}: ReadingTocSheetProps) {
  const insets = useSafeAreaInsets();
  const flatItems = useMemo(() => flattenEpubToc(toc), [toc]);
  const activeItem = useMemo(
    () => findActiveEpubTocItem(toc, currentSourceId),
    [currentSourceId, toc],
  );
  const navigableCount = useMemo(() => countNavigableEpubTocItems(toc), [toc]);
  const scrollViewRef = useRef<ScrollView>(null);
  const hasAutoScrolledRef = useRef(false);

  useEffect(() => {
    if (visible) {
      hasAutoScrolledRef.current = false;
    }
  }, [visible]);

  const handleCurrentRowLayout = useCallback((event: LayoutChangeEvent) => {
    if (hasAutoScrolledRef.current) {
      return;
    }
    hasAutoScrolledRef.current = true;
    const targetY = Math.max(
      0,
      event.nativeEvent.layout.y - AUTO_SCROLL_TOP_OFFSET,
    );
    if (targetY <= 0) {
      return;
    }
    requestAnimationFrame(() => {
      scrollViewRef.current?.scrollTo({ y: targetY, animated: false });
    });
  }, []);

  if (!visible) {
    return null;
  }

  return (
    <Modal
      testID="toc-modal"
      visible={true}
      transparent={true}
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={styles.modalRoot}>
        <Pressable testID="toc-backdrop" onPress={onClose} style={styles.backdrop} />
        <View style={styles.sheet}>
          <View style={styles.handleArea}>
            <View style={styles.handle} />
          </View>

          <View style={styles.header}>
            <View style={styles.headerTextBlock}>
              <Text style={styles.eyebrow}>Contents</Text>
              <Text style={styles.title}>{navigableCount} navigable entries</Text>
            </View>
            <Pressable testID="toc-close" onPress={onClose} style={styles.closeButton}>
              <Text style={styles.closeText}>x</Text>
            </Pressable>
          </View>

          <ScrollView
            ref={scrollViewRef}
            style={styles.list}
            contentContainerStyle={{ paddingBottom: Math.max(insets.bottom + 18, 32) }}
          >
            {flatItems.length === 0 ? (
              <View testID="toc-empty-state" style={styles.emptyState}>
                <Text style={styles.emptyText}>No table of contents available.</Text>
              </View>
            ) : (
              flatItems.map(({ item, depth }) => {
                const action = resolveReadingTocItemAction(item, currentSourceId);
                const isCurrent = activeItem?.id === item.id;
                const progressLabel = item.source_id
                  ? getTocProgressLabel(tocProgressBySourceId[item.source_id])
                  : null;
                return (
                  <Pressable
                    key={item.id}
                    testID={`toc-press-${item.id}`}
                    disabled={!action}
                    onLayout={isCurrent ? handleCurrentRowLayout : undefined}
                    onPress={() => {
                      if (action) {
                        onSelectSourceId(action.sourceId, action.type);
                      }
                    }}
                  >
                    <View
                      testID={`toc-row-${item.id}`}
                      style={[
                        styles.row,
                        { paddingLeft: 14 + depth * 18 },
                        isCurrent ? styles.currentRow : null,
                        !action ? styles.disabledRow : null,
                      ]}
                    >
                      <Text
                        style={[
                          styles.rowTitle,
                          isCurrent ? styles.currentText : null,
                          !action ? styles.disabledText : null,
                        ]}
                        numberOfLines={2}
                      >
                        {item.title}
                      </Text>
                      {isCurrent ? (
                        <Text testID={`toc-current-${item.id}`} style={styles.badge}>
                          Current
                        </Text>
                      ) : progressLabel ? (
                        <Text testID={`toc-progress-${item.id}`} style={styles.progressBadge}>
                          {progressLabel}
                        </Text>
                      ) : !action ? (
                        <Text testID={`toc-unavailable-${item.id}`} style={styles.mutedBadge}>
                          Unavailable
                        </Text>
                      ) : null}
                    </View>
                  </Pressable>
                );
              })
            )}
          </ScrollView>
        </View>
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
  sheet: {
    maxHeight: "76%",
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
    borderBottomWidth: 1,
    borderBottomColor: colorTokens.border.default,
    paddingHorizontal: 20,
    paddingBottom: 16,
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
  closeText: {
    color: colorTokens.text.secondary,
    fontSize: 16,
    lineHeight: 18,
  },
  list: {
    flexShrink: 1,
    paddingHorizontal: 12,
    paddingTop: 12,
  },
  row: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    marginBottom: 8,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "transparent",
    paddingRight: 12,
    paddingVertical: 10,
  },
  currentRow: {
    borderColor: rgbaToken(colorTokens.status.warningRgb, 0.42),
    backgroundColor: rgbaToken(colorTokens.status.warningRgb, 0.12),
  },
  disabledRow: {
    opacity: 0.62,
  },
  rowTitle: {
    flex: 1,
    color: colorTokens.text.secondary,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "600",
  },
  currentText: {
    color: colorTokens.status.warning,
  },
  disabledText: {
    color: colorTokens.action.secondaryBg,
  },
  badge: {
    color: colorTokens.status.warning,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.8,
    textTransform: "uppercase",
  },
  mutedBadge: {
    color: colorTokens.action.secondaryBg,
    fontSize: 10,
    letterSpacing: 0.7,
    textTransform: "uppercase",
  },
  progressBadge: {
    overflow: "hidden",
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colorTokens.border.default,
    backgroundColor: colorTokens.surface.card,
    paddingHorizontal: 8,
    paddingVertical: 2,
    color: colorTokens.text.muted,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.7,
    textTransform: "uppercase",
  },
  emptyState: {
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colorTokens.border.default,
    backgroundColor: colorTokens.surface.card,
    paddingHorizontal: 16,
    paddingVertical: 18,
  },
  emptyText: {
    color: colorTokens.text.secondary,
    fontSize: 14,
    lineHeight: 20,
    textAlign: "center",
  },
});

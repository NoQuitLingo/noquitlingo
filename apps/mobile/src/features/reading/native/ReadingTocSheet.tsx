import React, { useMemo } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  countNavigableEpubTocItems,
  findActiveEpubTocItem,
  flattenEpubToc,
  type EpubTocItem,
} from "@lumoralingo/shared";
import {
  AppBottomSheetModal,
  BottomSheetScrollView,
  BottomSheetView,
} from "../../../components/AppBottomSheet";

export type ReadingTocItemAction =
  | { type: "current"; sourceId: string }
  | { type: "navigate"; sourceId: string };

interface ReadingTocSheetProps {
  visible: boolean;
  toc: EpubTocItem[];
  currentSourceId: string;
  onClose: () => void;
  onSelectSourceId: (sourceId: string, actionType: ReadingTocItemAction["type"]) => void;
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

  return (
    <AppBottomSheetModal
      visible={visible}
      onClose={onClose}
      testID="toc-modal"
      backdropTestID="toc-backdrop"
      handleTestID="toc-handle-area"
      snapPoints={["76%"]}
    >
      <BottomSheetView style={styles.sheetContent}>
        <View style={styles.header}>
          <View style={styles.headerTextBlock}>
            <Text style={styles.eyebrow}>Contents</Text>
            <Text style={styles.title}>{navigableCount} navigable entries</Text>
          </View>
          <Pressable testID="toc-close" onPress={onClose} style={styles.closeButton}>
            <Text style={styles.closeText}>x</Text>
          </Pressable>
        </View>

        <BottomSheetScrollView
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
              return (
                <Pressable
                  key={item.id}
                  testID={`toc-press-${item.id}`}
                  disabled={!action}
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
        </BottomSheetScrollView>
      </BottomSheetView>
    </AppBottomSheetModal>
  );
}

const styles = StyleSheet.create({
  sheetContent: {
    flex: 1,
    overflow: "hidden",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#dde1e7",
    paddingHorizontal: 20,
    paddingBottom: 16,
  },
  headerTextBlock: {
    flex: 1,
  },
  eyebrow: {
    color: "#6b7280",
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.8,
    textTransform: "uppercase",
  },
  title: {
    marginTop: 4,
    color: "#1b1f24",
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
    borderColor: "#dde1e7",
    backgroundColor: "#f8fafc",
  },
  closeText: {
    color: "#4b5563",
    fontSize: 16,
    lineHeight: 18,
  },
  list: {
    flex: 1,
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
    borderColor: "rgba(181, 118, 20, 0.42)",
    backgroundColor: "rgba(181, 118, 20, 0.12)",
  },
  disabledRow: {
    opacity: 0.62,
  },
  rowTitle: {
    flex: 1,
    color: "#374151",
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "600",
  },
  currentText: {
    color: "#b57614",
  },
  disabledText: {
    color: "#9ca3af",
  },
  badge: {
    color: "#b57614",
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.8,
    textTransform: "uppercase",
  },
  mutedBadge: {
    color: "#9ca3af",
    fontSize: 10,
    letterSpacing: 0.7,
    textTransform: "uppercase",
  },
  emptyState: {
    borderRadius: 18,
    borderWidth: 1,
    borderColor: "#dde1e7",
    backgroundColor: "#f8fafc",
    paddingHorizontal: 16,
    paddingVertical: 18,
  },
  emptyText: {
    color: "#4b5563",
    fontSize: 14,
    lineHeight: 20,
    textAlign: "center",
  },
});

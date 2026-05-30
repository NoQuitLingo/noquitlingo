import React, {
  useMemo,
} from "react";
import {
  Dimensions,
  Pressable,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ReadingLookupItem } from "../lookupItems";
import {
  AppBottomSheetModal,
  BottomSheetScrollView,
  BottomSheetView,
} from "../../../components/AppBottomSheet";

const LIST_BOTTOM_PADDING = 28;

interface ReadingLookupSheetProps {
  visible: boolean;
  items: ReadingLookupItem[];
  loadFailed: boolean;
  onClose: () => void;
  onJumpToSentence: (sentenceIndex: number) => void;
  onDeleteItem: (item: ReadingLookupItem) => void;
}

export function ReadingLookupSheet({
  visible,
  items,
  loadFailed,
  onClose,
  onJumpToSentence,
  onDeleteItem,
}: ReadingLookupSheetProps) {
  const insets = useSafeAreaInsets();
  const sheetMaxHeight = useMemo(
    () => Math.round(Dimensions.get("window").height * 0.72),
    [],
  );
  const snapPoints = useMemo(() => [sheetMaxHeight], [sheetMaxHeight]);
  const listBottomPadding = Math.max(LIST_BOTTOM_PADDING, insets.bottom + 16);

  return (
    <AppBottomSheetModal
      visible={visible}
      onClose={onClose}
      testID="lookup-modal"
      backdropTestID="lookup-backdrop"
      handleTestID="lookup-drag-area"
      handleIndicatorTestID="lookup-drag-handle"
      snapPoints={snapPoints}
      maxDynamicContentSize={sheetMaxHeight}
    >
      <BottomSheetView style={{ flex: 1, paddingHorizontal: 20 }}>
        <View style={{ marginBottom: 16 }}>
          <Text
            style={{
              color: "#1b1f24",
              fontSize: 22,
              lineHeight: 28,
              fontWeight: "700",
            }}
          >
            Lookups
          </Text>
          <Text
            style={{
              marginTop: 6,
              color: "#6b7280",
              fontSize: 12,
              lineHeight: 18,
            }}
          >
            Collected reading lookups for this article.
          </Text>
        </View>

        <BottomSheetScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ paddingBottom: listBottomPadding }}
        >
          {items.map((item) => (
            <View
              key={item.key}
              testID={`lookup-row-${item.key}`}
              style={{
                marginBottom: 12,
                flexDirection: "row",
                alignItems: "flex-start",
                borderRadius: 18,
                borderWidth: 1,
                borderColor: "#dde1e7",
                backgroundColor: "#f8fafc",
                paddingHorizontal: 14,
                paddingVertical: 12,
              }}
            >
              <Pressable
                testID={`lookup-jump-${item.key}`}
                onPress={() => onJumpToSentence(item.sentenceIndex)}
                style={{ flex: 1, paddingRight: 12 }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                  }}
                >
                  <Text
                    style={{
                      color: "#1b1f24",
                      fontSize: 14,
                      fontWeight: "700",
                    }}
                  >
                    {item.text}
                  </Text>
                  {item.count > 1 ? (
                    <Text
                      style={{
                        color: "#6b7280",
                        fontSize: 11,
                        lineHeight: 16,
                        fontWeight: "700",
                      }}
                    >
                      {item.count}x
                    </Text>
                  ) : null}
                </View>
                <Text
                  style={{
                    marginTop: 8,
                    color: "#4b5563",
                    fontSize: 12,
                    lineHeight: 18,
                  }}
                  numberOfLines={2}
                >
                  {item.sentence || "Jump back to this sentence."}
                </Text>
              </Pressable>

              <Pressable
                testID={`lookup-delete-${item.key}`}
                onPress={() => onDeleteItem(item)}
                style={{ paddingHorizontal: 2, paddingVertical: 2 }}
              >
                <Text style={{ color: "#6b7280", fontSize: 16, lineHeight: 18 }}>
                  x
                </Text>
              </Pressable>
            </View>
          ))}

          {items.length === 0 ? (
            <View
              testID="lookup-empty-state"
              style={{
                borderRadius: 18,
                borderWidth: 1,
                borderColor: "#dde1e7",
                backgroundColor: "#f8fafc",
                paddingHorizontal: 16,
                paddingVertical: 18,
              }}
            >
              <Text
                style={{
                  color: "#4b5563",
                  fontSize: 14,
                  lineHeight: 20,
                  textAlign: "center",
                }}
              >
                {loadFailed
                  ? "Could not load lookup history right now."
                  : "No lookups yet for this article."}
              </Text>
            </View>
          ) : null}
        </BottomSheetScrollView>
      </BottomSheetView>
    </AppBottomSheetModal>
  );
}

export type { ReadingLookupSheetProps };

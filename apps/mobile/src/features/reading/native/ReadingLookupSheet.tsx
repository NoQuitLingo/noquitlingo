import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Animated,
  Dimensions,
  Modal,
  PanResponder,
  Pressable,
  ScrollView,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { X } from "lucide-react-native";
import type { ReadingLookupItem } from "../lookupItems";
import { colorTokens, rgbaToken } from "../../../styles/tokens";

const DRAG_CLOSE_THRESHOLD = 96;
const LIST_BOTTOM_PADDING = 28;

interface ReadingLookupSheetProps {
  visible: boolean;
  items: ReadingLookupItem[];
  loadFailed: boolean;
  onClose: () => void;
  onJumpToSentence: (sentenceIndex: number, sourceId: string) => void;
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
  const listBottomPadding = Math.max(LIST_BOTTOM_PADDING, insets.bottom + 16);
  const dragY = useRef(new Animated.Value(0)).current;
  const [backdropVisible, setBackdropVisible] = useState(visible);

  useEffect(() => {
    if (visible) {
      dragY.setValue(0);
      setBackdropVisible(true);
    }
  }, [dragY, visible]);

  const closeImmediately = useCallback(() => {
    setBackdropVisible(false);
    onClose();
  }, [onClose]);

  const closeWithSheetAnimation = useCallback(() => {
    setBackdropVisible(false);
    Animated.timing(dragY, {
      toValue: sheetMaxHeight,
      duration: 140,
      useNativeDriver: true,
    }).start(() => onClose());
  }, [dragY, onClose, sheetMaxHeight]);

  const dragHandlePanResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: (_event, gestureState) =>
          gestureState.dy > 6 &&
          Math.abs(gestureState.dy) > Math.abs(gestureState.dx),
        onPanResponderMove: (_event, gestureState) => {
          dragY.setValue(Math.max(gestureState.dy, 0));
        },
        onPanResponderRelease: (_event, gestureState) => {
          const shouldClose =
            gestureState.dy > DRAG_CLOSE_THRESHOLD || gestureState.vy > 1.1;

          if (shouldClose) {
            closeWithSheetAnimation();
            return;
          }

          Animated.spring(dragY, {
            toValue: 0,
            useNativeDriver: true,
          }).start();
        },
        onPanResponderTerminate: () => {
          Animated.spring(dragY, {
            toValue: 0,
            useNativeDriver: true,
          }).start();
        },
      }),
    [closeWithSheetAnimation, dragY],
  );

  if (!visible) {
    return null;
  }

  return (
    <Modal
      testID="lookup-modal"
      visible={true}
      transparent={true}
      animationType="none"
      onRequestClose={closeImmediately}
    >
      <View style={{ flex: 1, justifyContent: "flex-end" }}>
        <Pressable
          testID="lookup-backdrop"
          pointerEvents={backdropVisible ? "auto" : "none"}
          onPress={closeImmediately}
          style={{
            position: "absolute",
            top: 0,
            right: 0,
            bottom: 0,
            left: 0,
            backgroundColor: backdropVisible
              ? rgbaToken(colorTokens.overlay.scrimRgb, 0.28)
              : "transparent",
          }}
        />

        <Animated.View
          style={{
            maxHeight: sheetMaxHeight,
            overflow: "hidden",
            borderTopLeftRadius: 28,
            borderTopRightRadius: 28,
            backgroundColor: colorTokens.surface.raised,
            shadowColor: colorTokens.overlay.scrim,
            shadowOpacity: 0.12,
            shadowRadius: 18,
            shadowOffset: { width: 0, height: -4 },
            elevation: 24,
            transform: [{ translateY: dragY }],
          }}
        >
          <View
            testID="lookup-drag-area"
            {...dragHandlePanResponder.panHandlers}
            style={{
              alignItems: "center",
              paddingTop: 10,
              paddingBottom: 14,
            }}
          >
            <View
              testID="lookup-drag-handle"
              style={{
                width: 42,
                height: 4,
                borderRadius: 999,
                backgroundColor: colorTokens.action.secondaryBg,
              }}
            />
          </View>

          <View style={{ flexShrink: 1, paddingHorizontal: 20 }}>
            <View style={{ marginBottom: 16 }}>
              <Text
                style={{
                  color: colorTokens.text.primary,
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
                  color: colorTokens.text.muted,
                  fontSize: 12,
                  lineHeight: 18,
                }}
              >
                Collected lookups for this reading.
              </Text>
            </View>

            <ScrollView
              style={{ flexShrink: 1 }}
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
                    borderColor: colorTokens.border.default,
                    backgroundColor: colorTokens.surface.card,
                    paddingHorizontal: 14,
                    paddingVertical: 12,
                  }}
                >
                  <Pressable
                    testID={`lookup-jump-${item.key}`}
                    onPress={() =>
                      onJumpToSentence(item.sentenceIndex, item.sourceId)
                    }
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
                          color: colorTokens.text.primary,
                          fontSize: 14,
                          fontWeight: "700",
                        }}
                      >
                        {item.text}
                      </Text>
                      {item.count > 1 ? (
                        <Text
                          style={{
                            color: colorTokens.text.muted,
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
                        color: colorTokens.text.secondary,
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
                    accessibilityLabel={`Remove ${item.text} from lookup history`}
                    onPress={() => onDeleteItem(item)}
                    style={{
                      alignItems: "center",
                      justifyContent: "center",
                      paddingHorizontal: 4,
                      paddingVertical: 4,
                    }}
                  >
                    <X size={16} color={colorTokens.text.muted} />
                  </Pressable>
                </View>
              ))}

              {items.length === 0 ? (
                <View
                  testID="lookup-empty-state"
                  style={{
                    borderRadius: 18,
                    borderWidth: 1,
                    borderColor: colorTokens.border.default,
                    backgroundColor: colorTokens.surface.card,
                    paddingHorizontal: 16,
                    paddingVertical: 18,
                  }}
                >
                  <Text
                    style={{
                      color: colorTokens.text.secondary,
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
            </ScrollView>
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
}

export type { ReadingLookupSheetProps };

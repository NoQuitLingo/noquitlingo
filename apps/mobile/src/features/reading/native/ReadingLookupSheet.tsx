import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Dimensions,
  Modal,
  Pressable,
  ScrollView,
  Text,
  View,
} from "react-native";
import {
  Gesture,
  GestureDetector,
  GestureHandlerRootView,
} from "react-native-gesture-handler";
import Reanimated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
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
  isLoading?: boolean;
  hasMore?: boolean;
  onLoadMore?: () => void;
  onRetry?: () => void;
  onClose: () => void;
  onJumpToSentence: (sentenceIndex: number, sourceId: string) => void;
  onDeleteItem: (item: ReadingLookupItem) => void;
}

export function ReadingLookupSheet({
  visible,
  items,
  loadFailed,
  isLoading = false,
  hasMore = false,
  onLoadMore,
  onRetry,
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
  const dragY = useSharedValue(0);
  const dragClosing = useSharedValue(false);
  const [backdropVisible, setBackdropVisible] = useState(visible);

  useEffect(() => {
    if (visible) {
      dragY.value = 0;
      dragClosing.value = false;
      setBackdropVisible(true);
    }
  }, [dragClosing, dragY, visible]);

  const closeImmediately = useCallback(() => {
    setBackdropVisible(false);
    onClose();
  }, [onClose]);

  const hideBackdrop = useCallback(() => {
    setBackdropVisible(false);
  }, []);

  const finishDragClose = useCallback(() => {
    onClose();
  }, [onClose]);

  const dragGesture = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetY([-6, 6])
        .failOffsetX([-24, 24])
        .onStart(() => {
          cancelAnimation(dragY);
          dragClosing.value = false;
        })
        .onUpdate((event) => {
          dragY.value = Math.max(event.translationY, 0);
        })
        .onEnd((event) => {
          const shouldClose =
            event.translationY > DRAG_CLOSE_THRESHOLD ||
            event.velocityY > 1_100;

          if (shouldClose) {
            dragClosing.value = true;
            scheduleOnRN(hideBackdrop);
            dragY.value = withTiming(
              sheetMaxHeight,
              { duration: 140 },
              (finished) => {
                if (finished) {
                  scheduleOnRN(finishDragClose);
                }
              },
            );
            return;
          }

          dragY.value = withSpring(0);
        })
        .onFinalize(() => {
          if (!dragClosing.value && dragY.value > 0) {
            dragY.value = withSpring(0);
          }
        }),
    [dragClosing, dragY, finishDragClose, hideBackdrop, sheetMaxHeight],
  );

  const dragStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: dragY.value }],
  }));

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
      <GestureHandlerRootView testID="lookup-gesture-root" style={{ flex: 1 }}>
        <View
          accessibilityViewIsModal
          style={{ flex: 1, justifyContent: "flex-end" }}
        >
          <Pressable
            testID="lookup-backdrop"
            accessible={false}
            importantForAccessibility="no"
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

          <Reanimated.View
            style={[
              {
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
              },
              dragStyle,
            ]}
          >
            <GestureDetector gesture={dragGesture}>
              <View
                testID="lookup-drag-area"
                accessible={false}
                importantForAccessibility="no"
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
            </GestureDetector>

            <View style={{ flexShrink: 1, paddingHorizontal: 20 }}>
              <View
                style={{
                  marginBottom: 16,
                  flexDirection: "row",
                  alignItems: "flex-start",
                  justifyContent: "space-between",
                }}
              >
                <View style={{ flex: 1, paddingRight: 12 }}>
                  <Text
                    accessibilityRole="header"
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
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Close lookups"
                  onPress={closeImmediately}
                  hitSlop={10}
                  style={{ padding: 4 }}
                >
                  <X size={20} color={colorTokens.text.muted} />
                </Pressable>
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
                      accessibilityRole="button"
                      accessibilityLabel={`Return to ${item.text} in the reading`}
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
                      accessibilityRole="button"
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

                {isLoading && items.length === 0 ? (
                  <View
                    testID="lookup-loading-state"
                    accessible
                    accessibilityLabel="Loading lookups"
                    accessibilityRole="progressbar"
                    style={{ alignItems: "center", paddingVertical: 24 }}
                  >
                    <ActivityIndicator color={colorTokens.action.primaryBg} />
                  </View>
                ) : null}

                {!isLoading && items.length === 0 ? (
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
                        ? "We couldn't load your lookups. Try again."
                        : "No lookups yet for this article."}
                    </Text>
                    {loadFailed ? (
                      <Pressable
                        testID="lookup-retry"
                        accessibilityRole="button"
                        onPress={onRetry}
                        style={{
                          alignItems: "center",
                          marginTop: 12,
                          borderRadius: 14,
                          borderWidth: 1,
                          borderColor: colorTokens.border.default,
                          paddingHorizontal: 16,
                          paddingVertical: 10,
                        }}
                      >
                        <Text
                          style={{
                            color: colorTokens.text.secondary,
                            fontSize: 12,
                            fontWeight: "700",
                          }}
                        >
                          Retry
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                ) : null}

                {hasMore && items.length > 0 ? (
                  <Pressable
                    testID="lookup-load-more"
                    accessibilityRole="button"
                    disabled={isLoading}
                    onPress={onLoadMore}
                    style={{
                      alignItems: "center",
                      borderRadius: 16,
                      borderWidth: 1,
                      borderColor: colorTokens.border.default,
                      paddingHorizontal: 16,
                      paddingVertical: 12,
                      opacity: isLoading ? 0.6 : 1,
                    }}
                  >
                    {isLoading ? (
                      <ActivityIndicator
                        size="small"
                        color={colorTokens.action.primaryBg}
                      />
                    ) : (
                      <Text
                        style={{
                          color: colorTokens.text.secondary,
                          fontSize: 12,
                          fontWeight: "700",
                        }}
                      >
                        Load more
                      </Text>
                    )}
                  </Pressable>
                ) : null}
              </ScrollView>
            </View>
          </Reanimated.View>
        </View>
      </GestureHandlerRootView>
    </Modal>
  );
}

export type { ReadingLookupSheetProps };

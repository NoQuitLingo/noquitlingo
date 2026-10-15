import React, { memo, useCallback } from "react";
import {
  ActivityIndicator,
  useWindowDimensions,
  FlatList,
  Modal,
  Pressable,
  Text,
  View,
  type ListRenderItem,
} from "react-native";
import {
  GestureDetector,
  GestureHandlerRootView,
} from "react-native-gesture-handler";
import Reanimated from "react-native-reanimated";
import { useModalSheetMotion } from "../../../components/ui/useModalSheetMotion";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { X } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import type { ReadingLookupItem } from "../lookupItems";
import { rgbaToken } from "../../../styles/tokens";
import { useMobileTheme } from "../../../theme/mobileThemeContext";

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

const lookupKeyExtractor = (item: ReadingLookupItem) => item.key;

const ReadingLookupRow = memo(function ReadingLookupRow({
  item,
  onJumpToSentence,
  onDeleteItem,
}: Pick<ReadingLookupSheetProps, "onJumpToSentence" | "onDeleteItem"> & {
  item: ReadingLookupItem;
}) {
  const { t, formatter } = useI18n();
  const { colors } = useMobileTheme();

  return (
    <View
      testID={`lookup-row-${item.key}`}
      style={{
        marginBottom: 12,
        flexDirection: "row",
        alignItems: "flex-start",
        borderRadius: 18,
        borderWidth: 1,
        borderColor: colors.border.default,
        backgroundColor: colors.surface.card,
        paddingHorizontal: 14,
        paddingVertical: 12,
      }}
    >
      <Pressable
        testID={`lookup-jump-${item.key}`}
        accessibilityRole="button"
        accessibilityLabel={t("dictionary:readingLookups.returnTo", {
          term: item.text,
        })}
        onPress={() => onJumpToSentence(item.sentenceIndex, item.sourceId)}
        style={{ flex: 1, paddingEnd: 12 }}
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
              color: colors.text.primary,
              fontSize: 14,
              fontWeight: "700",
            }}
          >
            {item.text}
          </Text>
          {item.count > 1 ? (
            <Text
              style={{
                color: colors.text.muted,
                fontSize: 11,
                lineHeight: 16,
                fontWeight: "700",
              }}
            >
              {t("dictionary:context.sourceOccurrences", {
                formattedCount: formatter.formatNumber(item.count),
              })}
            </Text>
          ) : null}
        </View>
        <Text
          style={{
            marginTop: 8,
            color: colors.text.secondary,
            fontSize: 12,
            lineHeight: 18,
          }}
          numberOfLines={2}
        >
          {item.sentence || t("dictionary:readingLookups.jumpToSentence")}
        </Text>
      </Pressable>

      <Pressable
        testID={`lookup-delete-${item.key}`}
        accessibilityRole="button"
        accessibilityLabel={t("dictionary:readingLookups.remove", {
          term: item.text,
        })}
        onPress={() => onDeleteItem(item)}
        style={{
          alignItems: "center",
          justifyContent: "center",
          paddingHorizontal: 4,
          paddingVertical: 4,
        }}
      >
        <X size={16} color={colors.text.muted} />
      </Pressable>
    </View>
  );
});

export function ReadingLookupSheet(props: ReadingLookupSheetProps) {
  const { height } = useWindowDimensions();
  const motion = useModalSheetMotion(props.visible, props.onClose, height);
  return motion.presented ? (
    <ReadingLookupSheetContent
      {...props}
      onClose={motion.close}
      motion={motion}
      sheetMaxHeight={Math.round(height * 0.72)}
    />
  ) : null;
}

function ReadingLookupSheetContent({
  items,
  loadFailed,
  isLoading = false,
  hasMore = false,
  onLoadMore,
  onRetry,
  onClose,
  onJumpToSentence,
  onDeleteItem,
  motion,
  sheetMaxHeight,
}: ReadingLookupSheetProps & {
  motion: ReturnType<typeof useModalSheetMotion>;
  sheetMaxHeight: number;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const listBottomPadding = Math.max(LIST_BOTTOM_PADDING, insets.bottom + 16);
  const renderLookupItem = useCallback<ListRenderItem<ReadingLookupItem>>(
    ({ item }) => (
      <ReadingLookupRow
        item={item}
        onJumpToSentence={onJumpToSentence}
        onDeleteItem={onDeleteItem}
      />
    ),
    [onDeleteItem, onJumpToSentence],
  );

  return (
    <Modal
      testID="lookup-modal"
      visible={true}
      transparent={true}
      animationType="none"
      onRequestClose={onClose}
    >
      <GestureHandlerRootView testID="lookup-gesture-root" style={{ flex: 1 }}>
        <View
          accessibilityViewIsModal
          style={{ flex: 1, justifyContent: "flex-end" }}
        >
          <Reanimated.View
            style={[
              { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
              motion.backdropStyle,
            ]}
            pointerEvents={motion.backdropVisible ? "auto" : "none"}
          >
            <Pressable
              testID="lookup-backdrop"
              accessible={false}
              importantForAccessibility="no"
              pointerEvents={motion.backdropVisible ? "auto" : "none"}
              onPress={onClose}
              style={{
                position: "absolute",
                top: 0,
                right: 0,
                bottom: 0,
                left: 0,
                backgroundColor: motion.backdropVisible
                  ? rgbaToken(colors.overlay.scrimRgb, 0.28)
                  : "transparent",
              }}
            />
          </Reanimated.View>

          <Reanimated.View
            pointerEvents={motion.backdropVisible ? "auto" : "none"}
            accessibilityElementsHidden={!motion.backdropVisible}
            importantForAccessibility={
              motion.backdropVisible ? "auto" : "no-hide-descendants"
            }
            style={[
              {
                maxHeight: sheetMaxHeight,
                overflow: "hidden",
                borderTopLeftRadius: 28,
                borderTopRightRadius: 28,
                backgroundColor: colors.surface.raised,
                shadowColor: colors.overlay.scrim,
                shadowOpacity: 0.12,
                shadowRadius: 18,
                shadowOffset: { width: 0, height: -4 },
                elevation: 24,
              },
              motion.sheetStyle,
            ]}
          >
            <GestureDetector gesture={motion.gesture}>
              <View
                testID="lookup-drag-area"
                accessible={false}
                importantForAccessibility="no"
                style={{
                  alignItems: "center",
                  minHeight: 44,
                  justifyContent: "center",
                }}
              >
                <View
                  testID="lookup-drag-handle"
                  style={{
                    width: 42,
                    height: 4,
                    borderRadius: 999,
                    backgroundColor: colors.action.secondaryBg,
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
                <View style={{ flex: 1, paddingEnd: 12 }}>
                  <Text
                    accessibilityRole="header"
                    style={{
                      color: colors.text.primary,
                      fontSize: 22,
                      lineHeight: 28,
                      fontWeight: "700",
                    }}
                  >
                    {t("dictionary:readingLookups.shortTitle")}
                  </Text>
                  <Text
                    style={{
                      marginTop: 6,
                      color: colors.text.muted,
                      fontSize: 12,
                      lineHeight: 18,
                    }}
                  >
                    {t("dictionary:readingLookups.description")}
                  </Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("dictionary:readingLookups.close")}
                  onPress={onClose}
                  hitSlop={10}
                  style={{ padding: 4 }}
                >
                  <X size={20} color={colors.text.muted} />
                </Pressable>
              </View>

              <FlatList
                testID="lookup-list"
                data={items}
                keyExtractor={lookupKeyExtractor}
                renderItem={renderLookupItem}
                initialNumToRender={8}
                maxToRenderPerBatch={4}
                windowSize={3}
                removeClippedSubviews={false}
                style={{ flexShrink: 1 }}
                contentContainerStyle={{ paddingBottom: listBottomPadding }}
                ListEmptyComponent={
                  isLoading ? (
                    <View
                      testID="lookup-loading-state"
                      accessible
                      accessibilityLabel={t(
                        "dictionary:readingLookups.loadingA11y",
                      )}
                      accessibilityRole="progressbar"
                      style={{ alignItems: "center", paddingVertical: 24 }}
                    >
                      <ActivityIndicator color={colors.action.primaryBg} />
                    </View>
                  ) : (
                    <View
                      testID="lookup-empty-state"
                      style={{
                        borderRadius: 18,
                        borderWidth: 1,
                        borderColor: colors.border.default,
                        backgroundColor: colors.surface.card,
                        paddingHorizontal: 16,
                        paddingVertical: 18,
                      }}
                    >
                      <Text
                        style={{
                          color: colors.text.secondary,
                          fontSize: 14,
                          lineHeight: 20,
                          textAlign: "center",
                        }}
                      >
                        {loadFailed
                          ? t("dictionary:readingLookups.loadFailedMobile")
                          : t("dictionary:readingLookups.emptyArticle")}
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
                            borderColor: colors.border.default,
                            paddingHorizontal: 16,
                            paddingVertical: 10,
                          }}
                        >
                          <Text
                            style={{
                              color: colors.text.secondary,
                              fontSize: 12,
                              fontWeight: "700",
                            }}
                          >
                            {t("dictionary:readingLookups.retry")}
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                  )
                }
                ListFooterComponent={
                  hasMore && items.length > 0 ? (
                    <Pressable
                      testID="lookup-load-more"
                      accessibilityRole="button"
                      disabled={isLoading}
                      onPress={onLoadMore}
                      style={{
                        alignItems: "center",
                        borderRadius: 16,
                        borderWidth: 1,
                        borderColor: colors.border.default,
                        paddingHorizontal: 16,
                        paddingVertical: 12,
                        opacity: isLoading ? 0.6 : 1,
                      }}
                    >
                      {isLoading ? (
                        <ActivityIndicator
                          size="small"
                          color={colors.action.primaryBg}
                        />
                      ) : (
                        <Text
                          style={{
                            color: colors.text.secondary,
                            fontSize: 12,
                            fontWeight: "700",
                          }}
                        >
                          {t("dictionary:readingLookups.loadMore")}
                        </Text>
                      )}
                    </Pressable>
                  ) : null
                }
              />
            </View>
          </Reanimated.View>
        </View>
      </GestureHandlerRootView>
    </Modal>
  );
}

export type { ReadingLookupSheetProps };

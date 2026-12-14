import React, { memo, useCallback } from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  Text,
  View,
  type ListRenderItem,
} from "react-native";
import { ReadingDrawer } from "./ReadingDrawer";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { X } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import type { ReadingLookupItem } from "../lookupItems";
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
  const { t } = useI18n();
  return (
    <ReadingDrawer
      visible={props.visible}
      title={t("dictionary:readingLookups.shortTitle")}
      closeLabel={t("dictionary:readingLookups.close")}
      onClose={props.onClose}
      testIDPrefix="lookup"
    >
      <ReadingLookupList {...props} />
    </ReadingDrawer>
  );
}

function ReadingLookupList({
  items,
  loadFailed,
  isLoading = false,
  hasMore = false,
  onLoadMore,
  onRetry,
  onJumpToSentence,
  onDeleteItem,
}: ReadingLookupSheetProps) {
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
          // Android can retain the progress label if the empty state reuses this host.
          <View
            key="loading"
            testID="lookup-loading-state"
            accessible
            accessibilityLabel={t("dictionary:readingLookups.loadingA11y")}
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
              <ActivityIndicator size="small" color={colors.action.primaryBg} />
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
  );
}

export type { ReadingLookupSheetProps };

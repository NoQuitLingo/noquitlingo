import {
  ActivityIndicator,
  FlatList,
  Pressable,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ReviewWorkspaceEntry } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { rgbaToken } from "../../styles/tokens";
import { ReadingDrawer } from "../reading/native/ReadingDrawer";

export function ReviewChapterSidebar({
  visible,
  title,
  items,
  selectedId,
  isLoading,
  error,
  hasMore,
  onLoadMore,
  onRetry,
  onSelect,
  onClose,
}: {
  visible: boolean;
  title: string;
  items: ReviewWorkspaceEntry[];
  selectedId: string;
  isLoading: boolean;
  error: unknown;
  hasMore: boolean;
  onLoadMore: () => void;
  onRetry: () => void;
  onSelect: (entry: ReviewWorkspaceEntry) => void;
  onClose: () => void;
}) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  return (
    <ReadingDrawer
      visible={visible}
      title={t("learning:reviewWorkspace.agenda")}
      subtitle={title}
      closeLabel={t("reading:review.closePanel")}
      onClose={onClose}
      testIDPrefix="review-chapter-sidebar"
    >
      <FlatList
        data={items}
        keyExtractor={(entry) => entry.id}
        initialNumToRender={8}
        maxToRenderPerBatch={4}
        windowSize={3}
        removeClippedSubviews={false}
        onEndReached={hasMore && !isLoading && !error ? onLoadMore : undefined}
        style={{ flexShrink: 1 }}
        contentContainerStyle={{
          paddingBottom: Math.max(28, insets.bottom + 16),
        }}
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: item.id === selectedId }}
            onPress={() => {
              onSelect(item);
              onClose();
            }}
            style={{
              paddingHorizontal: 14,
              paddingVertical: 12,
              marginBottom: 12,
              borderRadius: 18,
              borderWidth: 1,
              borderColor:
                item.id === selectedId
                  ? colors.action.primaryBg
                  : colors.border.default,
              backgroundColor:
                item.id === selectedId
                  ? rgbaToken(colors.action.primaryBgRgb, 0.08)
                  : colors.surface.card,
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
            {item.context !== item.text ? (
              <Text
                numberOfLines={2}
                style={{
                  color: colors.text.secondary,
                  fontSize: 12,
                  lineHeight: 18,
                  marginTop: 4,
                }}
              >
                {item.context}
              </Text>
            ) : null}
          </Pressable>
        )}
        ListFooterComponent={
          error ? (
            <Pressable
              onPress={onRetry}
              accessibilityRole="button"
              style={{ padding: 16 }}
            >
              <Text style={{ color: colors.action.primaryBg }}>
                {t("common:actions.retry")}
              </Text>
            </Pressable>
          ) : isLoading ? (
            <View style={{ paddingVertical: 12 }}>
              <ActivityIndicator color={colors.text.secondary} />
            </View>
          ) : null
        }
      />
    </ReadingDrawer>
  );
}

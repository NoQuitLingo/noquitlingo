import { ActivityIndicator, FlatList, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { X } from "lucide-react-native";
import type { ReviewWorkspaceEntry } from "@noquitlingo/api";
import { reviewLexicalTerm } from "@noquitlingo/shared";
import { useI18n } from "@noquitlingo/i18n/react";
import { usePodcastStyles } from "../../components/podcast/podcastStyles";
import { StyledPressable as Pressable } from "../../components/ui/StyledPressable";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { ReadingDrawer } from "../reading/native/ReadingDrawer";

export function ReviewChapterSidebar({
  visible,
  title,
  items,
  selectedId,
  busy,
  onMarkKnown,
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
  busy: boolean;
  onMarkKnown: (text: string) => void;
  isLoading: boolean;
  error: unknown;
  hasMore: boolean;
  onLoadMore: () => void;
  onRetry: () => void;
  onSelect: (entry: ReviewWorkspaceEntry) => void;
  onClose: () => void;
}) {
  const { colors } = useMobileTheme();
  const rowStyles = usePodcastStyles();
  const { t, formatter } = useI18n();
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
        maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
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
          <View
            className="flex-row"
            style={[
              rowStyles.STYLE_PODCAST_EPISODE_LIST_ROW,
              item.id === selectedId
                ? rowStyles.STYLE_PODCAST_EPISODE_LIST_ROW_CURRENT
                : null,
            ]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityState={{
                selected: item.id === selectedId,
                disabled: busy,
              }}
              disabled={busy}
              onPress={() => {
                onSelect(item);
                onClose();
              }}
              style={({ pressed }) => ({
                flex: 1,
                minHeight: 48,
                justifyContent: "center",
                paddingHorizontal: 6,
                paddingVertical: 8,
                opacity: pressed ? 0.82 : 1,
              })}
            >
              <Text
                className={
                  item.kind === "sentence"
                    ? "text-text-primary text-sm leading-5"
                    : "text-text-primary text-sm font-medium"
                }
              >
                {item.text}
              </Text>
              {item.context !== item.text ? (
                <Text
                  className="text-text-muted text-[10px] mt-1"
                  numberOfLines={2}
                >
                  {item.context}
                </Text>
              ) : null}
            </Pressable>
            {reviewLexicalTerm(item) ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={formatter.formatList(
                  [t("dictionary:actions.markKnown"), item.text],
                  { type: "unit" },
                )}
                accessibilityState={{ disabled: busy }}
                disabled={busy}
                onPress={() => onMarkKnown(item.text)}
                style={({ pressed }) => ({
                  width: 48,
                  minHeight: 48,
                  justifyContent: "center",
                  alignItems: "center",
                  opacity: busy || pressed ? 0.45 : 1,
                })}
              >
                <X size={20} strokeWidth={1.6} color={colors.text.secondary} />
              </Pressable>
            ) : null}
          </View>
        )}
        ListEmptyComponent={
          !isLoading && !hasMore && !error ? (
            <Text style={{ color: colors.text.secondary, paddingVertical: 16 }}>
              {t("learning:reviewWorkspace.empty")}
            </Text>
          ) : null
        }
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

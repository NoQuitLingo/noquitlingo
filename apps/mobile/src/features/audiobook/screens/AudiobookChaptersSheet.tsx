import { useMemo } from "react";
import { ActivityIndicator, FlatList, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Play, X } from "lucide-react-native";
import type { AudiobookChapter } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";

import { NativeBottomSheet } from "../../../components/ui/NativeBottomSheet";
import { StyledPressable } from "../../../components/ui/StyledPressable";
import { createThemedStyles } from "../../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";

export function AudiobookChaptersSheet({
  chapters,
  currentTrackId,
  onDismiss,
  onSelect,
  selectingTrackId,
}: {
  chapters: readonly AudiobookChapter[];
  currentTrackId: string | null;
  onDismiss: () => void;
  onSelect: (chapter: AudiobookChapter) => void;
  selectingTrackId: string | null;
}) {
  const { formatter, t } = useI18n();
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(chapterStyles);
  const insets = useSafeAreaInsets();
  const orderedChapters = useMemo(
    () =>
      [...chapters].sort(
        (left, right) => left.display_order - right.display_order,
      ),
    [chapters],
  );

  return (
    <NativeBottomSheet
      visible
      onDismiss={onDismiss}
      testID="audiobook-player-chapters-sheet"
    >
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.heading}>
          {t("content:audiobook.chapters")}
        </Text>
        <StyledPressable
          accessibilityLabel={t("content:audiobook.closeChapters")}
          accessibilityRole="button"
          onPress={onDismiss}
          style={styles.closeButton}
        >
          <X color={colors.text.secondary} size={22} />
        </StyledPressable>
      </View>
      <FlatList
        data={orderedChapters}
        keyExtractor={(chapter) => chapter.track_id}
        extraData={{ currentTrackId, selectingTrackId }}
        initialNumToRender={12}
        maxToRenderPerBatch={8}
        windowSize={5}
        contentContainerStyle={{ paddingBottom: Math.max(16, insets.bottom) }}
        renderItem={({ item }) => {
          const selected = item.track_id === currentTrackId;
          const busy = item.track_id === selectingTrackId;
          const disabled =
            item.availability !== "available" || selectingTrackId !== null;
          return (
            <StyledPressable
              accessibilityRole="button"
              accessibilityState={{ selected, disabled, busy }}
              disabled={disabled}
              onPress={() => onSelect(item)}
              style={({ pressed }) => [
                styles.row,
                selected ? styles.selectedRow : null,
                pressed ? styles.pressedRow : null,
                disabled && !busy ? styles.disabledRow : null,
              ]}
            >
              {busy ? (
                <ActivityIndicator color={colors.text.primary} size="small" />
              ) : (
                <Play
                  color={selected ? colors.text.primary : colors.text.muted}
                  size={18}
                />
              )}
              <Text
                numberOfLines={2}
                style={[styles.title, selected ? styles.selectedTitle : null]}
              >
                {formatter.formatNumber(item.display_order + 1)} · {item.title}
              </Text>
            </StyledPressable>
          );
        }}
      />
    </NativeBottomSheet>
  );
}

const chapterStyles = createThemedStyles(({ colors }) => ({
  header: {
    alignItems: "center",
    borderBottomColor: colors.border.default,
    borderBottomWidth: 1,
    flexDirection: "row",
    paddingHorizontal: 16,
    paddingBottom: 8,
  },
  heading: {
    color: colors.text.primary,
    flex: 1,
    fontSize: 18,
    fontWeight: "700",
  },
  closeButton: {
    alignItems: "center",
    justifyContent: "center",
    height: 44,
    width: 44,
  },
  row: {
    alignItems: "center",
    borderBottomColor: colors.border.default,
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: 12,
    minHeight: 64,
    paddingHorizontal: 20,
    paddingVertical: 14,
  },
  selectedRow: { backgroundColor: colors.surface.subtle },
  pressedRow: { backgroundColor: colors.surface.cardHover },
  disabledRow: { opacity: 0.5 },
  title: {
    color: colors.text.secondary,
    flex: 1,
    fontSize: 14,
    lineHeight: 20,
  },
  selectedTitle: { color: colors.text.primary, fontWeight: "700" },
}));

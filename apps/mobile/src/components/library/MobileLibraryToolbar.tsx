import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Plus, RefreshCw, Search, X } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";

import { rgbaToken } from "../../styles/tokens";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { StyledPressable } from "../ui/StyledPressable";

type MobileLibrarySearch = {
  noun: string;
  onChange: (query: string) => void;
  query: string;
};

type MobileLibraryAddAction = {
  accessibilityLabel: string;
  onPress: () => void;
};

export function MobileLibraryToolbar({
  addAction,
  itemCount,
  isRefreshPending = false,
  onRefresh,
  search,
}: {
  addAction?: MobileLibraryAddAction;
  itemCount: number | null;
  isRefreshPending?: boolean;
  onRefresh?: () => void;
  search?: MobileLibrarySearch;
}) {
  const { formatter, t } = useI18n();
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(toolbarStyles);
  const itemCountLabel =
    itemCount == null
      ? null
      : t("sources:library.itemCount", {
          count: itemCount,
          formattedCount: formatter.formatNumber(itemCount),
        });

  return (
    <View style={styles.toolbar} testID="mobile-library-toolbar">
      <View style={styles.summaryRow}>
        {itemCountLabel ? (
          <Text style={styles.summary}>{itemCountLabel}</Text>
        ) : (
          <View
            accessible
            accessibilityLabel={t("common:status.loading")}
            accessibilityRole="progressbar"
            style={styles.loadingSummary}
          />
        )}

        <View style={styles.actions}>
          {addAction ? (
            <StyledPressable
              accessibilityLabel={addAction.accessibilityLabel}
              accessibilityRole="button"
              hitSlop={4}
              onPress={addAction.onPress}
              style={({ pressed }) => [
                styles.actionButton,
                styles.addButton,
                pressed ? styles.actionButtonPressed : null,
              ]}
            >
              <Plus color={colors.text.muted} size={14} />
              <Text style={styles.addButtonText}>
                {t("common:actions.add")}
              </Text>
            </StyledPressable>
          ) : null}

          {onRefresh ? (
            <StyledPressable
              accessibilityLabel={t("common:actions.refresh")}
              accessibilityRole="button"
              accessibilityState={{
                busy: isRefreshPending,
                disabled: isRefreshPending,
              }}
              disabled={isRefreshPending}
              hitSlop={4}
              onPress={onRefresh}
              style={({ pressed }) => [
                styles.actionButton,
                styles.refreshButton,
                isRefreshPending ? styles.disabled : null,
                pressed && !isRefreshPending
                  ? styles.actionButtonPressed
                  : null,
              ]}
            >
              {isRefreshPending ? (
                <ActivityIndicator color={colors.text.muted} size="small" />
              ) : (
                <RefreshCw color={colors.text.muted} size={14} />
              )}
            </StyledPressable>
          ) : null}
        </View>
      </View>

      {search ? (
        <View style={styles.searchShell}>
          <Search color={colors.text.muted} size={17} />
          <TextInput
            accessibilityLabel={t("sources:library.search.label", {
              noun: search.noun,
            })}
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={search.onChange}
            placeholder={t("sources:library.search.placeholder", {
              noun: search.noun,
            })}
            placeholderTextColor={colors.text.muted}
            returnKeyType="search"
            selectionColor={colors.action.primaryBg}
            style={styles.searchInput}
            value={search.query}
          />
          {search.query.trim() ? (
            <StyledPressable
              accessibilityLabel={t("sources:library.actions.clearSearch")}
              accessibilityRole="button"
              hitSlop={8}
              onPress={() => search.onChange("")}
              style={({ pressed }) => [
                styles.searchClearButton,
                pressed ? styles.searchClearButtonPressed : null,
              ]}
            >
              <X color={colors.text.muted} size={14} />
            </StyledPressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const toolbarStyles = createThemedStyles(({ colors, shadows }) => ({
  actions: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
  },
  actionButton: {
    alignItems: "center",
    backgroundColor: colors.surface.raised,
    borderColor: colors.border.default,
    borderRadius: 999,
    borderWidth: 1,
    height: 36,
    justifyContent: "center",
    minWidth: 36,
  },
  actionButtonPressed: {
    backgroundColor: colors.surface.raisedHover,
  },
  addButton: {
    flexDirection: "row",
    gap: 6,
    paddingHorizontal: 10,
  },
  addButtonText: {
    color: colors.text.muted,
    fontSize: 12,
    fontWeight: "500",
  },
  disabled: {
    opacity: 0.5,
  },
  loadingSummary: {
    backgroundColor: colors.surface.raised,
    borderRadius: 999,
    height: 14,
    width: 88,
  },
  refreshButton: {
    width: 36,
  },
  searchClearButton: {
    alignItems: "center",
    backgroundColor: colors.surface.raised,
    borderRadius: 999,
    height: 28,
    justifyContent: "center",
    width: 28,
  },
  searchClearButtonPressed: {
    backgroundColor: colors.surface.cardHover,
  },
  searchInput: {
    color: colors.text.primary,
    flex: 1,
    fontSize: 14,
    minHeight: 42,
    paddingHorizontal: 10,
    paddingVertical: 0,
  },
  searchShell: {
    alignItems: "center",
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.96),
    borderColor: colors.border.default,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    minHeight: 44,
    paddingHorizontal: 13,
    ...shadows.soft,
  },
  summary: {
    color: colors.text.muted,
    flexShrink: 1,
    fontSize: 12,
  },
  summaryRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
  },
  toolbar: {
    gap: 12,
    marginBottom: 14,
  },
}));

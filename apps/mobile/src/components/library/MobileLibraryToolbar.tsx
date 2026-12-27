import {
  ActivityIndicator,
  I18nManager,
  TextInput,
  View,
  type ViewStyle,
} from "react-native";
import { ChromeText as Text } from "../ui/ChromeText";
import { Plus, RefreshCw, Search, X } from "lucide-react-native";
import { useI18n } from "@noquitlingo/i18n/react";

import { spacingTokens } from "../../styles/tokens";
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
  isRefreshPending = false,
  onRefresh,
  search,
}: {
  addAction?: MobileLibraryAddAction;
  isRefreshPending?: boolean;
  onRefresh?: () => void;
  search?: MobileLibrarySearch;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(toolbarStyles);
  if (!search && !addAction && !onRefresh) return null;

  return (
    <View style={styles.toolbar} testID="mobile-library-toolbar">
      {search ? (
        <View style={styles.searchShell} testID="mobile-library-search">
          <Search color={colors.text.muted} size={14} />
          <TextInput
            maxFontSizeMultiplier={1.7}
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
      {addAction || onRefresh ? (
        <View style={styles.actions} testID="mobile-library-actions">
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
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.6}
                style={styles.addButtonText}
              >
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
      ) : null}
    </View>
  );
}

export const mobileLibraryToolbarRowStyle = {
  alignItems: "center",
  flexDirection: "row",
  marginBottom: spacingTokens.sm,
  minHeight: 44,
} as const satisfies ViewStyle;

const toolbarStyles = createThemedStyles(({ colors }) => ({
  actions: {
    alignItems: "center",
    flexDirection: "row",
    flexShrink: 0,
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
    textAlign: I18nManager.isRTL ? "right" : "auto",
    flex: 1,
    fontSize: 14,
    height: 34,
    minWidth: 0,
    paddingHorizontal: 10,
    paddingVertical: 0,
  },
  searchShell: {
    alignItems: "center",
    backgroundColor: colors.surface.raised,
    borderColor: colors.border.default,
    borderRadius: 999,
    borderWidth: 1,
    flex: 1,
    flexDirection: "row",
    height: 36,
    minWidth: 0,
    paddingHorizontal: 10,
  },
  toolbar: {
    ...mobileLibraryToolbarRowStyle,
    gap: spacingTokens.sm,
    justifyContent: "flex-end",
  },
}));

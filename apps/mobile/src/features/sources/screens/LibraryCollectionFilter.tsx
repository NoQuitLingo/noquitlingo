import type { ReactNode } from "react";
import { ScrollView, Text, View } from "react-native";
import { StyledPressable } from "../../../components/ui/StyledPressable";
import { useI18n } from "@lumoralingo/i18n/react";
import { useThemedStyles } from "../../../theme/mobileThemeContext";
import { styles } from "./SourcesScreen.styles";
import type { LibraryCollectionOption } from "./SourcesScreen.helpers";

export function LibraryCollectionFilter({
  action,
  activeCollectionKey,
  itemCount,
  onSelect,
  options,
  resetVersion,
}: {
  action?: ReactNode;
  activeCollectionKey: string | null;
  itemCount: number;
  onSelect: (collectionKey: string | null) => void;
  options: Pick<LibraryCollectionOption, "count" | "key" | "label">[];
  resetVersion: number;
}) {
  const themedStyles = useThemedStyles(styles);
  const { formatter, t } = useI18n();
  if (options.length === 0 && !action) return null;

  const renderChip = ({
    count,
    key,
    label,
  }: {
    count: number;
    key: string | null;
    label: string;
  }) => {
    const active = activeCollectionKey === key;
    const countLabel = t("sources:library.itemCount", {
      count,
      formattedCount: formatter.formatNumber(count),
    });
    return (
      <StyledPressable
        key={key ?? "all"}
        accessibilityLabel={t("sources:library.a11y.collection", {
          label,
          count: countLabel,
        })}
        accessibilityRole="button"
        accessibilityState={{ selected: active }}
        onPress={() => onSelect(key)}
        style={({ pressed }) => [
          themedStyles.collectionFilterChip,
          active
            ? themedStyles.collectionFilterChipActive
            : themedStyles.collectionFilterChipInactive,
          pressed
            ? active
              ? themedStyles.collectionFilterChipActivePressed
              : themedStyles.collectionFilterChipPressed
            : null,
        ]}
      >
        <Text
          style={[
            themedStyles.collectionFilterLabel,
            active ? themedStyles.collectionFilterLabelActive : null,
          ]}
          numberOfLines={1}
        >
          {label}
        </Text>
        <Text
          style={[
            themedStyles.collectionFilterCount,
            active ? themedStyles.collectionFilterLabelActive : null,
          ]}
          numberOfLines={1}
        >
          {formatter.formatNumber(count, {
            maximumFractionDigits: 1,
            notation: "compact",
          })}
        </Text>
      </StyledPressable>
    );
  };

  return (
    <View style={themedStyles.collectionFilterSection}>
      <ScrollView
        key={resetVersion}
        horizontal
        removeClippedSubviews={false}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={themedStyles.collectionFilterContent}
        testID={`library-collection-filter-scroll-${resetVersion}`}
      >
        {renderChip({
          count: itemCount,
          key: null,
          label: t("sources:library.collections.all"),
        })}
        {options.map((option) =>
          renderChip({
            count: option.count,
            key: option.key,
            label: option.label,
          }),
        )}
        {action}
      </ScrollView>
    </View>
  );
}

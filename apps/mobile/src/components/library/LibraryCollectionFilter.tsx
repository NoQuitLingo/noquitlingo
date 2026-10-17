import { playMobileHaptic } from "../../lib/mobileHaptics";
import { useEffect, type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import Animated, {
  interpolateColor,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { ScrollView } from "react-native-gesture-handler";
import { useI18n } from "@lumoralingo/i18n/react";

import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { StyledPressable } from "../ui/StyledPressable";

export type MobileLibraryCollectionOption = {
  count: number;
  key: string;
  label: string;
};

function CollectionChip({
  active,
  accessibilityLabel,
  label,
  count,
  onPress,
}: {
  active: boolean;
  accessibilityLabel: string;
  label: string;
  count: string;
  onPress: () => void;
}) {
  const styles = useThemedStyles(collectionFilterStyles);
  const { colors } = useMobileTheme();
  const selected = useSharedValue(active ? 1 : 0);
  useEffect(() => {
    selected.value = withTiming(active ? 1 : 0, {
      duration: 140,
      reduceMotion: ReduceMotion.System,
    });
  }, [active, selected]);
  const fill = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(
      selected.value,
      [0, 1],
      [colors.surface.card, colors.action.primaryBg],
    ),
  }));
  return (
    <StyledPressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.chip,
        active ? styles.chipActive : styles.chipInactive,
        pressed
          ? active
            ? styles.chipActivePressed
            : styles.chipPressed
          : null,
      ]}
    >
      {({ pressed }) => (
        <>
          <Animated.View
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[
              StyleSheet.absoluteFill,
              { borderRadius: 999 },
              fill,
              { opacity: pressed ? 0 : 1 },
            ]}
          />
          <Text
            style={[styles.label, active ? styles.labelActive : null]}
            numberOfLines={1}
          >
            {label}
          </Text>
          <Text
            style={[styles.count, active ? styles.labelActive : null]}
            numberOfLines={1}
          >
            {count}
          </Text>
        </>
      )}
    </StyledPressable>
  );
}

export function LibraryCollectionFilter({
  action,
  activeCollectionKey,
  itemCount,
  onSelect,
  options,
  resetVersion = 0,
}: {
  action?: ReactNode;
  activeCollectionKey: string | null;
  itemCount: number;
  onSelect: (collectionKey: string | null) => void;
  options: readonly MobileLibraryCollectionOption[];
  resetVersion?: number;
}) {
  const styles = useThemedStyles(collectionFilterStyles);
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
      <CollectionChip
        key={key ?? "all"}
        active={active}
        accessibilityLabel={t("sources:library.a11y.collection", {
          label,
          count: countLabel,
        })}
        label={label}
        count={formatter.formatNumber(count, {
          maximumFractionDigits: 1,
          notation: "compact",
        })}
        onPress={() => {
          onSelect(key);
          if (!active) playMobileHaptic("selection");
        }}
      />
    );
  };

  return (
    <View style={styles.section}>
      <ScrollView
        key={resetVersion}
        horizontal
        // Native horizontal drags win over the tab pager, including at edges.
        // Do not activate on DOWN: the RN chips must still receive taps.
        shouldActivateOnStart={false}
        disallowInterruption
        nestedScrollEnabled
        removeClippedSubviews={false}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.content}
        testID={`library-collection-filter-scroll-${resetVersion}`}
      >
        {renderChip({
          count: itemCount,
          key: null,
          label: t("sources:library.collections.all"),
        })}
        {options.map((option) => renderChip(option))}
        {action}
      </ScrollView>
    </View>
  );
}

const collectionFilterStyles = createThemedStyles(({ colors }) => ({
  chip: {
    alignItems: "center",
    borderColor: colors.border.default,
    borderRadius: 999,
    borderWidth: 1,
    flexDirection: "row",
    gap: 6,
    minHeight: 44,
    paddingHorizontal: 12,
  },
  chipActive: {
    backgroundColor: colors.action.primaryBg,
    borderColor: colors.action.primaryBg,
  },
  chipActivePressed: {
    backgroundColor: colors.action.primaryBgPressed,
  },
  chipInactive: {
    backgroundColor: colors.surface.card,
  },
  chipPressed: {
    backgroundColor: colors.surface.cardHover,
    borderColor: colors.border.hover,
  },
  content: {
    alignItems: "center",
    gap: 8,
    paddingEnd: 16,
  },
  count: {
    color: colors.text.muted,
    fontSize: 12,
  },
  label: {
    color: colors.text.secondary,
    fontSize: 12,
    fontWeight: "500",
  },
  labelActive: {
    color: colors.action.primaryFg,
  },
  section: {
    marginBottom: 14,
  },
}));

import { View, type StyleProp, type ViewStyle } from "react-native";

import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";

/** Shared two-column loading geometry for every mobile Library category. */
export function MobileLibraryCoverSkeleton({
  style,
}: {
  style?: StyleProp<ViewStyle>;
} = {}) {
  const styles = useThemedStyles(skeletonStyles);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.cover, style]}
    >
      <View style={styles.coverLine} />
      <View style={[styles.coverLine, styles.shortLine]} />
      <View style={styles.coverFootnote} />
    </View>
  );
}

export function MobileLibraryCardSkeleton() {
  const styles = useThemedStyles(skeletonStyles);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <MobileLibraryCoverSkeleton />
      <View style={styles.metadata}>
        <View style={styles.titleRows}>
          <View style={styles.titleLine} />
          <View style={[styles.titleLine, styles.shortLine]} />
        </View>
        <View style={styles.subtitleRow}>
          <View style={styles.subtitleLine} />
        </View>
      </View>
    </View>
  );
}

export function MobileLibraryGridSkeletonRow({
  label,
  style,
  testID,
}: {
  label?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const styles = useThemedStyles(skeletonStyles);
  return (
    <View
      testID={testID}
      accessible={Boolean(label)}
      accessibilityRole={label ? "progressbar" : undefined}
      accessibilityLabel={label}
      accessibilityState={label ? { busy: true } : undefined}
      style={[styles.row, style]}
    >
      {[0, 1].map((column) => (
        <View key={column} style={styles.cell}>
          <MobileLibraryCardSkeleton />
        </View>
      ))}
    </View>
  );
}

export function MobileLibraryGridSkeleton({
  label,
  rowCount = 2,
  style,
}: {
  label: string;
  rowCount?: number;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={style}>
      {Array.from({ length: rowCount }, (_, row) => (
        <MobileLibraryGridSkeletonRow
          key={row}
          label={row === 0 ? label : undefined}
          testID="mobile-library-skeleton-row"
        />
      ))}
    </View>
  );
}

const skeletonStyles = createThemedStyles(({ colors }) => ({
  cell: {
    flex: 1,
    minWidth: 0,
  },
  cover: {
    aspectRatio: 2 / 3,
    backgroundColor: colors.surface.raised,
    borderColor: colors.border.subtle,
    borderRadius: 14,
    borderWidth: 1,
    gap: 8,
    justifyContent: "center",
    padding: 16,
    width: "100%",
  },
  coverFootnote: {
    backgroundColor: colors.surface.subtle,
    borderRadius: 4,
    bottom: 20,
    height: 6,
    position: "absolute",
    start: 16,
    width: "30%",
  },
  coverLine: {
    backgroundColor: colors.surface.subtle,
    borderRadius: 4,
    height: 8,
    width: "72%",
  },
  metadata: {
    marginTop: 12,
  },
  row: {
    columnGap: 12,
    flexDirection: "row",
    marginBottom: 12,
    width: "100%",
  },
  shortLine: {
    width: "48%",
  },
  subtitleLine: {
    backgroundColor: colors.surface.subtle,
    borderRadius: 4,
    height: 10,
    width: "56%",
  },
  subtitleRow: {
    height: 16,
    justifyContent: "center",
    marginTop: 4,
  },
  titleLine: {
    backgroundColor: colors.surface.subtle,
    borderRadius: 4,
    height: 14,
    width: "82%",
  },
  titleRows: {
    height: 40,
    justifyContent: "space-around",
  },
}));

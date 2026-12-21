import { View, type StyleProp, type ViewStyle } from "react-native";

import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";
import { CoverArtworkSkeleton } from "./CoverArtworkSkeleton";
import { BookCoverArtworkSkeleton } from "./BookCoverArtworkSkeleton";

type CoverVariant = "default" | "book";

/** Shared loading geometry for mobile Library covers. */
export function MobileLibraryCoverSkeleton({
  style,
  variant = "default",
}: {
  style?: StyleProp<ViewStyle>;
  variant?: CoverVariant;
} = {}) {
  const styles = useThemedStyles(skeletonStyles);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.cover, style]}
    >
      {variant === "book" ? (
        <BookCoverArtworkSkeleton />
      ) : (
        <CoverArtworkSkeleton />
      )}
    </View>
  );
}

export function MobileLibraryCardSkeleton({
  variant = "default",
}: {
  variant?: CoverVariant;
} = {}) {
  const styles = useThemedStyles(skeletonStyles);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <MobileLibraryCoverSkeleton variant={variant} />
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
  columnCount = 2,
  label,
  style,
  testID,
  variant = "default",
}: {
  columnCount?: number;
  label?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  variant?: CoverVariant;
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
      {Array.from({ length: columnCount }, (_, column) => (
        <View key={column} style={styles.cell}>
          <MobileLibraryCardSkeleton variant={variant} />
        </View>
      ))}
    </View>
  );
}

export function MobileLibraryGridSkeleton({
  columnCount,
  label,
  rowCount = 2,
  style,
  variant = "default",
}: {
  columnCount?: number;
  label: string;
  rowCount?: number;
  style?: StyleProp<ViewStyle>;
  variant?: CoverVariant;
}) {
  return (
    <View style={style}>
      {Array.from({ length: rowCount }, (_, row) => (
        <MobileLibraryGridSkeletonRow
          key={row}
          columnCount={columnCount}
          label={row === 0 ? label : undefined}
          testID="mobile-library-skeleton-row"
          variant={variant}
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
    borderRadius: 14,
    overflow: "hidden",
    width: "100%",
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

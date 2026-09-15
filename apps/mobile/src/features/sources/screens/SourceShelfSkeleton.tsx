import { View } from "react-native";
import { createThemedStyles } from "../../../theme/mobileTheme";
import { useThemedStyles } from "../../../theme/mobileThemeContext";
import { styles as shelfStyles } from "./SourcesScreen.styles";

/** The same cover slot is used before metadata and while its bitmap loads. */
export function SourceShelfSkeletonCover() {
  const themedStyles = useThemedStyles(styles);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={themedStyles.cover}
    >
      <View style={themedStyles.coverLine} />
      <View style={[themedStyles.coverLine, themedStyles.shortLine]} />
      <View style={themedStyles.coverFootnote} />
    </View>
  );
}

export function SourceShelfControlsSkeleton() {
  const themedStyles = useThemedStyles(styles);
  const themedShelfStyles = useThemedStyles(shelfStyles);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <View style={themedShelfStyles.sourceSelectorSection}>
        <View style={themedShelfStyles.sourceSegmentedControl}>
          {[0, 1, 2].map((key) => (
            <View key={key} style={themedShelfStyles.sourceSegmentButton}>
              <View style={themedStyles.controlLabel} />
            </View>
          ))}
        </View>
      </View>
      <View style={themedShelfStyles.librarySearchSection}>
        <View style={themedShelfStyles.librarySearchShell}>
          <View style={themedStyles.controlLabel} />
        </View>
      </View>
      <View style={themedStyles.collectionRow}>
        {[0, 1, 2].map((key) => (
          <View key={key} style={themedStyles.collectionChip} />
        ))}
      </View>
    </View>
  );
}

export function SourceShelfSkeletonCard() {
  const themedStyles = useThemedStyles(styles);
  const themedShelfStyles = useThemedStyles(shelfStyles);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <SourceShelfSkeletonCover />
      <View style={themedShelfStyles.libraryItemMetadata}>
        <View style={themedStyles.titleRows}>
          <View style={themedStyles.titleLine} />
          <View style={[themedStyles.titleLine, themedStyles.shortLine]} />
        </View>
        <View style={themedStyles.subtitleRow}>
          <View style={themedStyles.subtitleLine} />
        </View>
      </View>
    </View>
  );
}

/** Loading rows live in the same LegendList layer as resolved rows. */
export function SourceShelfSkeletonRow({ label }: { label: string }) {
  const themedShelfStyles = useThemedStyles(shelfStyles);
  return (
    <View
      testID="source-shelf-skeleton-row"
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityState={{ busy: true }}
      style={themedShelfStyles.libraryGridRow}
    >
      {[0, 1].map((column) => (
        <View key={column} style={themedShelfStyles.libraryGridCell}>
          <SourceShelfSkeletonCard />
        </View>
      ))}
    </View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  cover: {
    aspectRatio: 2 / 3,
    width: "100%",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.border.subtle,
    backgroundColor: colors.surface.raised,
    padding: 16,
    justifyContent: "center",
    gap: 8,
  },
  coverLine: {
    backgroundColor: colors.surface.subtle,
    borderRadius: 4,
    height: 8,
    width: "72%",
  },
  shortLine: {
    width: "48%",
  },
  coverFootnote: {
    backgroundColor: colors.surface.subtle,
    borderRadius: 4,
    height: 6,
    width: "30%",
    position: "absolute",
    bottom: 20,
    start: 16,
  },
  controlLabel: {
    backgroundColor: colors.surface.subtle,
    borderRadius: 6,
    height: 10,
    width: "60%",
  },
  collectionRow: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 14,
  },
  collectionChip: {
    backgroundColor: colors.surface.raised,
    borderColor: colors.border.subtle,
    borderWidth: 1,
    borderRadius: 999,
    height: 34,
    width: 90,
  },
  titleRows: {
    height: 40,
    justifyContent: "space-around",
  },
  titleLine: {
    backgroundColor: colors.surface.subtle,
    borderRadius: 4,
    height: 14,
    width: "82%",
  },
  subtitleRow: {
    height: 16,
    marginTop: 4,
    justifyContent: "center",
  },
  subtitleLine: {
    backgroundColor: colors.surface.subtle,
    borderRadius: 4,
    height: 10,
    width: "56%",
  },
}));

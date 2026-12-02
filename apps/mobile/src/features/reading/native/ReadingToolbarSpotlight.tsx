import type { ReactNode } from "react";
import { View } from "react-native";
import { createThemedStyles } from "../../../theme/mobileTheme";
import { useThemedStyles } from "../../../theme/mobileThemeContext";

export type ReadingToolbarTarget =
  "highlights" | "wordWise" | "marker" | "contents" | "more";

export function ReadingToolbarSpotlight({
  focused,
  alwaysInteractive = false,
  keepActiveAppearance = false,
  children,
}: {
  focused?: boolean;
  alwaysInteractive?: boolean;
  keepActiveAppearance?: boolean;
  children: ReactNode;
}) {
  const styles = useThemedStyles(spotlightStyles);

  if (focused === undefined) return children;

  const interactive = focused || alwaysInteractive;
  return (
    <View
      style={[
        styles.target,
        focused && !keepActiveAppearance && styles.focused,
      ]}
      pointerEvents={interactive ? "auto" : "none"}
      accessibilityElementsHidden={!interactive}
      importantForAccessibility={interactive ? "auto" : "no-hide-descendants"}
    >
      {children}
    </View>
  );
}

const spotlightStyles = createThemedStyles(({ colors }) => ({
  target: { flexShrink: 1 },
  focused: {
    borderRadius: 8,
    backgroundColor: colors.status.infoContainer,
  },
}));

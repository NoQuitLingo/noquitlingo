import type { ReactNode } from "react";
import { View } from "react-native";
import { createThemedStyles } from "../../../theme/mobileTheme";
import { useThemedStyles } from "../../../theme/mobileThemeContext";

export type ReadingToolbarTarget =
  "highlights" | "wordWise" | "marker" | "contents" | "more";

export function ReadingToolbarSpotlight({
  focused,
  keepActiveAppearance = false,
  children,
}: {
  focused?: boolean;
  keepActiveAppearance?: boolean;
  children: ReactNode;
}) {
  const styles = useThemedStyles(spotlightStyles);

  if (focused === undefined) return children;

  return (
    <View
      style={[
        styles.target,
        focused && !keepActiveAppearance && styles.focused,
      ]}
      pointerEvents={focused ? "auto" : "none"}
      accessibilityElementsHidden={!focused}
      importantForAccessibility={focused ? "auto" : "no-hide-descendants"}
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

import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";

export const COMPACT_HEADER_BUTTON_HEIGHT = 32;

export function CompactHeaderButton({
  accessibilityLabel,
  children,
  expanded,
  onPress,
  testID,
  variant = "label",
}: {
  accessibilityLabel: string;
  children: ReactNode;
  expanded?: boolean;
  onPress: () => void;
  testID?: string;
  variant?: "icon" | "label" | "pill";
}) {
  const styles = useThemedStyles(buttonStyles);

  return (
    <Pressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={expanded === undefined ? undefined : { expanded }}
      onPress={onPress}
      style={styles.target}
      testID={testID}
    >
      <View
        style={[
          styles.face,
          variant === "icon" ? styles.iconFace : styles.labelFace,
          variant === "pill" && styles.pillFace,
        ]}
      >
        {children}
      </View>
    </Pressable>
  );
}

const buttonStyles = createThemedStyles(({ surfaces }) => ({
  // Keep the touch target larger than the visible outline without overlapping
  // the hit area of adjacent header controls.
  target: {
    minHeight: 44,
    minWidth: 44,
    flexShrink: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  face: {
    ...surfaces.card,
    minHeight: COMPACT_HEADER_BUTTON_HEIGHT,
    maxWidth: "100%",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
    borderWidth: 1,
  },
  iconFace: { width: COMPACT_HEADER_BUTTON_HEIGHT },
  labelFace: { gap: 6, paddingHorizontal: 10 },
  pillFace: { borderRadius: 999 },
}));
